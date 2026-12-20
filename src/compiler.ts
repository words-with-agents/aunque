import type { AuthoredPrompt } from "./author.ts";
import type { Branch, Diagnostic, Entry, Location } from "./catalog.ts";
import {
  analyzeClauses,
  checkedListItem,
  headerCondition,
  isActionVerb,
  parseAssistedAction,
  parsePrerequisite,
  prohibitedContinuation,
  proseSentences,
  startsWithGuard,
  unsupportedScope,
  type Abstention,
  type Clause,
  type ClauseCondition,
} from "./clauses.ts";
import { readGuard, readTerms } from "./guards.ts";
import { analyzeProgram } from "./policy.ts";
import { reviewCues } from "./turns.ts";
import {
  attachedObject,
  citedPassages,
  directObject,
  objectPronoun,
  paragraphCandidate,
  promptContext,
  referenceCue,
  type Passage,
  type PromptScope,
  type PromptRelation,
} from "./context.ts";
export type { PromptScope, PromptRelation } from "./context.ts";

export interface CompileOptions {
  scope?: string;
  rank?: number;
  facts?: readonly string[];
}

interface Origin {
  parent?: string;
  independent?: boolean;
  passage?: { offset: number; leading: boolean };
  id: string;
  entryId: string;
  source: Location;
  endColumn: number;
  start: number;
  end: number;
  scope: string;
  rank: number;
  branches: Branch[];
}

export interface Temporal {
  relation: "before" | "after" | "until";
  action: string;
  event: boolean;
}

export interface DirectiveNode extends Origin, Clause {
  kind: "directive";
  temporal?: Temporal;
  guardSource?: Location;
  /** When present, term offsets are relative to the directive, in UTF-16 code units. */
  conditions: (ClauseCondition & { start?: number; end?: number })[];
}

export type PromptNode =
  | DirectiveNode
  | (Origin & { kind: "fact" })
  | (Origin & { kind: "excluded" })
  | (Origin & { kind: "unresolved"; reason: Abstention["reason"] });

export interface CompiledPrompt {
  scopes: PromptScope[];
  relations: PromptRelation[];
  nodes: PromptNode[];
  diagnostics: Diagnostic[];
  coverage: Record<PromptNode["kind"] | "holes", number>;
}

type Reading = Pick<DirectiveNode, "norm" | "action" | "conditions" | "temporal" | "frequency">;
type ParsedReading = Reading & { command?: string; targetClitic?: boolean };

function directiveCue(text: string) {
  const body = text.replace(
    /^(?:(?:please|por favor|primero|first|then|luego|entonces|only|s[oó]lo|always|siempre|quiero que),?\s+)+/i,
    "",
  );
  if (
    /^(?:(?:you )?(?:must|mustn't|have to|do not|don't|never|cannot|can't)|(?:no )?(?:debes|puedes|tienes que)|nunca|evita|asegúrate de|está prohibido)\s+/i.test(
      body,
    )
  )
    return true;
  const verb = /^(?:no\s+)?(\p{L}+)/iu.exec(body)?.[1];
  return (
    !!verb &&
    isActionVerb(verb) &&
    !/^\p{L}+\s+(?:is|are|has|was|were|failed|succeeded|requires|es|son|requiere|está|están|falló)(?!\p{L})/iu.test(
      body,
    )
  );
}

function single(entry: Entry, text: string, prohibited = false) {
  const { clauses, abstentions } = analyzeClauses({ ...entry, text }, { prohibited });
  return clauses.length === 1 && !abstentions.length ? clauses[0] : undefined;
}

// A mandatory modal can introduce a domain-specific verb absent from the imperative
// dictionary. Reuse the clause parser to check the rest of the grammar.
function modalAction(entry: Entry, text: string): Reading | undefined {
  const match =
    /^((?:(?:if|si|when|while|cuando|mientras|unless|salvo que) [^,:]+[,:] )?(?:(?:you )?(?:must(?: not)?|mustn['’]t|do not|don['’]t|never|have to|need not)|(?:no )?(?:debes|tienes que)|hay que|está prohibido) )(\p{L}+)(?= |$)/iu.exec(
      text,
    );
  if (!match) return;
  const verb = match[2].toLowerCase();
  if (
    isActionVerb(verb) ||
    /^(?:no|not|never|nunca|forget|avoid|be|have|need|must|can|may|should|only|always|also|just|ever|even|first|second|third|then|next|still|again|once|twice|together|rather|instead|stop|fail|olvides|evites|dejes|solo|siempre|haber|ser|estar)$|(?:ing|ly|mente)$/.test(
      verb,
    )
  )
    return;
  if (
    /(?:debes|tienes que|hay que|está prohibido) $/i.test(match[1]) &&
    !/(?:ar|er|ir)$/.test(verb)
  )
    return;
  const parsed = single(entry, match[1] + "write" + text.slice(match[0].length));
  if (parsed?.action.startsWith("write"))
    return { ...parsed, action: verb + parsed.action.slice(5) };
}

export function canonicalProposalAction(words: string, explicit: boolean, spanishNegative: boolean) {
  if (
    /^(?:you|tú|the|el|la|los|las|please|por favor|for|para|first|second|third|next|finally|primero|segundo|tercero|a continuación|por último)(?: |$)/i.test(words) ||
    /(?<![\p{L}\p{M}])(?:is|are|has|was|were|failed|succeeded|requires|es|son|requiere|está|están|falló)(?![\p{L}\p{M}])/iu.test(words)
  )
    return;
  const entry: Entry = {
    id: "proposal",
    kind: "instructions",
    text: words,
    holes: 0,
    source: { path: "", line: 1, column: 1 },
  };
  const parsed =
    parseAssistedAction(words, explicit, spanishNegative) ??
    (explicit ? modalAction(entry, `You must ${words}`) : undefined);
  if (parsed?.norm === "must" && !parsed.conditions.length && !parsed.frequency)
    return parsed.action;
}

const timing = /\b(before|after|until|antes de|después de|hasta que) /i;
const objectStart = /^(?:a|an|any|the|this|that|these|those|my|your|its|our|their|it|them)$/i;
const bareObject = /^(?:code|docs|documentation|files|logs|tests)$/i;
const spanishClitic = /^(\p{L}+(?:ar|er|ir))(lo|la|los|las)(?= |$)/iu;

function reference(
  entry: Entry,
  value: string,
  relation: Temporal["relation"],
  spanish: boolean,
): Temporal {
  const explicitActor = /^you /i.test(value);
  const [first, ...rest] = (explicitActor ? value.slice(4) : value).split(" ");
  const word = first.toLowerCase();
  if (relation !== "until") {
    let verb: string | undefined;
    if (spanish ? /(?:ar|er|ir)$/.test(word) : explicitActor) verb = word;
    else if (
      !spanish &&
      word.endsWith("ing") &&
      (!rest.length ||
        objectStart.test(rest[0]) ||
        (rest.length === 1 && bareObject.test(rest[0])))
    ) {
      const base = word.slice(0, -3);
      verb = [base, base + "e", base.replace(/(.)\1$/, "$1")].find(isActionVerb);
    }
    const action = verb && single(entry, [verb, ...rest].join(" "))?.action;
    if (action) return { relation, action, event: false };
  }
  return { relation, action: value, event: true };
}

function extend(entry: Entry, sentence: string): ParsedReading | undefined {
  const text = sentence
    .normalize()
    .replace(/\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.!;]$/, "");
  const match = timing.exec(text);
  if (!match) return modalAction(entry, text);
  const marker = match[1].toLowerCase();
  const relation =
    marker === "before" || marker === "antes de"
      ? "before"
      : marker === "until" || marker === "hasta que"
        ? "until"
        : "after";
  const left = text.slice(0, match.index).trim();
  const right = text.slice(match.index + match[0].length);
  let command = left.replace(/,$/, ""),
    target = right;
  if (!left || /^(?:if |when |while |si |cuando |mientras |unless |salvo que ).*,$/i.test(left)) {
    const end = right.indexOf(",");
    if (end < 1) return;
    target = right.slice(0, end);
    command = (left + " " + right.slice(end + 1).trim()).trim();
  }
  if (
    !target ||
    timing.test(target) ||
    timing.test(command) ||
    /[,;:]|\b(?:and|or|but|unless|except|if|when|while|not|no|never|y|o|si|cuando|mientras|salvo|sin|nunca|then|luego)\b/i.test(
      target,
    )
  )
    return;
  const parsed = single(entry, command) ?? modalAction(entry, command);
  if (parsed) {
    const spanish = marker.endsWith(" de");
    const cliticTarget =
      marker === "hasta que" ? target.replace(/^(?:pueda|puedas|puedan|podamos) /i, "") : target;
    return {
      ...parsed,
      command,
      targetClitic: (spanish || marker === "hasta que") && spanishClitic.test(cliticTarget),
      temporal: reference(entry, target, relation, spanish),
    };
  }
}

// Bind only a single object named in this sentence. The original source span
// stays intact and the ordinary grammar still has to accept the expanded rule.
function internalReference(entry: Entry, sentence: string, prohibited = false): Reading | undefined {
  const text = sentence
    .normalize()
    .replaceAll("**", "")
    .replace(/\s+/g, " ")
    .replace(/[.!;]$/, "");
  const order = /^(.+?) (before|after|antes de|después de) (.+)$/i.exec(text);
  if (order && !prohibited) {
    const command = single(entry, order[1]);
    if (!command || command.conditions.length) return;
    const target = directObject(command.action);
    if (!target) return;
    const { pronoun, object } = target;
    const verb = / de$/i.test(order[2])
      ? spanishClitic.exec(order[3])
      : /^(?:you )?(\p{L}+) (it|them)$/iu.exec(order[3]);
    if (!verb || verb[0] !== order[3] || verb[2].toLowerCase() !== pronoun) return;
    const targetCommand = verb[0].slice(0, -verb[2].length).trimEnd();
    const result = extend(entry, `${order[1]} ${order[2]} ${targetCommand} ${object}`);
    if (result?.temporal && !result.temporal.event) return result;
    return;
  }
  const exception =
    /^(\p{L}+ the \p{L}+)(?: in place)? unless (?:asked|the user asks) to (\p{L}+) it$/iu.exec(
      text,
    );
  if (exception && isActionVerb(exception[2])) {
    const target = directObject(exception[1]);
    if (target?.pronoun === "it") return single(entry, text.slice(0, -2) + target.object, prohibited);
  }
  if (prohibited) return;
  const mention =
    /^((?:si|cuando) (?:menciona|incluye|hay|aparece|encuentras) (un|una|el|la) (\p{L}+)), (.+)$/iu.exec(
      text,
    );
  if (mention) {
    const [, guard, article, noun, command] = mention;
    const masculine = /^(?:un|el)$/i.test(article);
    const attached = attachedObject(command);
    if (
      !attached ||
      attached.pronoun !== (masculine ? "lo" : "la") ||
      /(?:ar|er|ir)$/.test(attached.verb) ||
      !/^(?: (?:desde|en) (?:el|la) \p{L}+(?: de \p{L}+)?)?$/iu.test(attached.rest)
    )
      return;
    const object = (masculine ? "el " : "la ") + noun;
    return single(entry, guard + ", " + attached.verb + " " + object + attached.rest);
  }
  const subject =
    /^if (?:a|an|the) (\p{L}+) is (?:not )?\p{L}+, \p{L}+ it(?: in the \p{L}+)?$/iu.exec(text);
  if (subject && objectPronoun(subject[1]) !== "them")
    return single(entry, text.replace(/, (\p{L}+) it\b/iu, ", $1 the " + subject[1]));
}

function startsWithRestriction(text: string) {
  return startsWithGuard(text) || timing.exec(text)?.index === 0;
}

function nominalContinuation(head: string, text: string) {
  const noun = /^(?:(?:a|an|the) (?:source )?|source )(\p{L}+)$/iu.exec(text)?.[1];
  if (noun && objectPronoun(noun)) return true;
  const english = /^(\p{L}+)(?: of (?:a|an|the) \p{L}+)?$/iu.exec(text);
  const number = english && objectPronoun(english[1]);
  return (
    (english &&
      (number === "them" ||
        bareObject.test(english[1]) ||
        (number === "it" && (english[1] !== text || /\b(?:a|an|the)$/i.test(head))))) ||
    /^(?:nuevo|nueva|nuevos|nuevas)(?: (?:del|de la|de los|de las) \p{L}+)?$/iu.test(text)
  );
}

function continuation(entry: Entry, row: Passage, head: string, end: number, next?: Passage) {
  if (!next?.continues || !/^[ \t]*\r?\n[ \t]*$/.test(entry.text.slice(end, next.index))) return;
  const prohibited = !!row.prohibition;
  if (prohibited && (row.item?.continuationRows !== 1 || !prohibitedContinuation(row, next))) return;
  const first = proseSentences(next.line).next().value;
  const tail = first?.text;
  if (
    !tail ||
    first?.ambiguousBoundary ||
    next.line.startsWith("**") ||
    (next.wraps && tail === next.line) ||
    !/^\p{Ll}/u.test(tail) ||
    directiveCue(tail) ||
    referenceCue(tail, false) === "imperative"
  )
    return;
  const fragment = tail.normalize().replace(/\s+/g, " ").replace(/[.!;]$/, "");
  if (!startsWithRestriction(fragment)) {
    let nominal = fragment;
    let spaces = 0;
    for (const { index } of fragment.matchAll(/ /g)) {
      if (startsWithRestriction(fragment.slice(index + 1))) {
        nominal = fragment.slice(0, index);
        break;
      }
      if (++spaces === 4) break;
    }
    if (!nominalContinuation(head, nominal)) return;
  }
  const text = head + " " + tail;
  if (
    /[\uFFFC?¿]|\{\{|\$\{|\b(?:only|s[oó]lo|not|never|no|nunca)\b/i.test(tail) ||
    unsupportedScope.test(text)
  )
    return;
  const reading = single(entry, text, prohibited) ?? (prohibited ? undefined : extend(entry, text));
  if (reading)
    return {
      text,
      reading,
      end: next.index + tail.length,
      endColumn: next.source.column + tail.length,
    };
}

export function compilePrompt(entry: Entry, options: CompileOptions = {}): CompiledPrompt {
  return compile(entry, options);
}

export function compileExceptions(
  entry: Entry & Partial<Pick<AuthoredPrompt, "origins">>,
  options: CompileOptions = {},
) {
  const compiled = compile(entry, options, { semantic: true });
  const exceptions: {
    rule: DirectiveNode;
    exception: PromptNode;
    condition: ClauseCondition;
    conditions: DirectiveNode["conditions"];
  }[] = [];
  const uncertain = new Set<number>();
  const result = { ...compiled, exceptions, uncertain };
  if (compiled.coverage.holes || entry.branches?.length) return result;

  // Ignore emphasis only when locating candidates. Parsing and citations still use
  // the original text so an ambiguous exception cannot narrow the rule silently.
  const candidates: number[] = [];
  for (const [i, node] of compiled.nodes.entries()) {
    if (node.kind !== "unresolved") continue;
    const plain = entry.text.slice(node.start, node.end).replace(/[*_]/g, "");
    if (/^This\s+rule\s+does\s+not\s+apply\b/i.test(plain)) candidates.push(i);
  }
  if (!candidates.length) return result;

  // A compound command can yield several nodes. Only a whole sentence can be the target.
  const sentences = new Map<number, string>();
  const listPrefixes = new Map<number, string>();
  for (const row of citedPassages(entry)) {
    if (row.list) listPrefixes.set(row.index + (row.line.startsWith("**") ? 2 : 0), row.list);
    if (row.header || row.wraps || row.continues || row.item?.dependent) continue;
    for (const { start, text } of proseSentences(row.line))
      sentences.set(row.index + start, text);
  }

  let part = 0;
  for (const i of candidates) {
    const exception = compiled.nodes[i];
    const text = sentences.get(exception.start);
    let target = i - 1;
    while (compiled.nodes[target]?.kind === "excluded") target--;
    const rule = compiled.nodes[target];
    const ruleText = rule && sentences.get(rule.start);
    if (entry.origins) while (entry.origins[part]?.end <= exception.start) part++;
    if (
      (rule?.kind === "directive" || rule?.kind === "unresolved") &&
      (rule.kind === "unresolved" || !rule.temporal) &&
      ruleText === entry.text.slice(rule.start, rule.end) &&
      /[.!](?:\*\*)?$/.test(ruleText) &&
      (!entry.origins || entry.origins[part]?.start <= rule.start)
    ) {
      const gap = entry.text.slice(rule.end, exception.start);
      const adjacent = rule.parent === exception.parent && /^[ \t]*(?:\r?\n[ \t]*)?$/.test(gap);
      const match = text && /^(This[ \t]+rule[ \t]+does[ \t]+not[ \t]+apply[ \t]+(?:if|when)[ \t]+)(.+?)[.!]?$/i.exec(text);
      if (rule.kind === "directive" && adjacent && match && !match[0].endsWith("?")) {
        const offset = exception.start - rule.start + match[1].length;
        const conditions = exceptionTerms(match[2], offset, exception.start);
        if (conditions) {
          rule.conditions.push(...conditions);
          exceptions.push({ rule, exception, condition: conditions[0], conditions });
          continue;
        }
      }
      // Formatting can obscure the attachment. Never apply the rule unconditionally
      // or resolve its pronoun while an adjacent exception remains unbound.
      let plain = gap.replace(/<!--[\s\S]*?-->(?:\r?\n)?/g, "").replace(/\*\*$/, "");
      const prefix = listPrefixes.get(exception.start);
      if (prefix && plain.endsWith(prefix)) plain = plain.slice(0, -prefix.length);
      if (/^[ \t]*(?:\r?\n[ \t]*)?$/.test(plain)) {
        uncertain.add(rule.start);
        if (rule.kind === "directive") {
          const { action: _action, norm: _norm, conditions: _conditions, ...origin } = rule;
          compiled.nodes[target] = { ...origin, kind: "unresolved", reason: "ambiguous" };
          compiled.coverage.directive--;
          compiled.coverage.unresolved++;
        }
      }
    }
    compiled.diagnostics.push({
      code: "semantic.unboundException",
      severity: "warning",
      source: exception.source,
      message: "Check which instruction this exception changes and when it applies.",
    });
  }
  return result;
}

function exceptionTerms(text: string, offset: number, group: number) {
  // A separate group keeps a compound exception independent of the instruction's guard.
  if (/\b(?:and|or)\b/i.test(text)) return readTerms(text, offset, "unless", group);
  const condition = headerCondition("unless " + text);
  if (
    condition &&
    /^[a-z0-9 -]+$/i.test(text) &&
    !referenceCue(condition.atom, true) &&
    !/\b(?:but|provided|otherwise|then|they|he|she|these|those|this|that)\b/i.test(condition.atom)
  )
    return [condition];
}

const quantifier = /^(?:for (?:each|every)|(?:para|por) cada) ([\p{L}\p{N}_-]+)(,\s+|:$)/iu;

function quantifiedBody(text: string, domain: string) {
  const match = quantifier.exec(text);
  if (match?.[1] === domain) return text.slice(match[0].length);
}

function quantifiedHeader(row?: Passage) {
  if (!row?.header) return;
  const match = quantifier.exec(row.line.replaceAll("**", ""));
  if (match?.[2] === ":") return match[1];
}

function startsQuantifier(row?: Passage) {
  return !!row && quantifier.test(row.line.replaceAll("**", ""));
}

function compile(
  entry: Entry,
  options: CompileOptions,
  { domain, semantic }: { domain?: string; semantic?: boolean } = {},
): CompiledPrompt {
  const { scope = entry.id, rank = 0 } = options;
  if (!Number.isSafeInteger(rank) || rank < 0) throw new RangeError("Expected a nonnegative rank.");
  const nodes: PromptNode[] = [];
  const diagnostics: Diagnostic[] = [];
  const reviewed = new Set<Location>();
  function review(source: Location) {
    if (reviewed.has(source)) return;
    reviewed.add(source);
    diagnostics.push({
      code: "compiler.review",
      severity: "warning",
      message: "Review the unclassified instruction.",
      source,
    });
  }
  const facts = new Set(options.facts);
  const { scopes, passages, holes } = promptContext(entry, { excludeExampleBlocks: semantic });
  const relations: PromptRelation[] = [];
  const quantifierScopes = new Set<PromptScope>();
  let list: { scope: PromptScope; outer: PromptScope[] } | undefined;
  let line = entry.source.line;
  let index = 0;
  for (const raw of entry.text.split("\n")) {
    const row = passages.get(line);
    const from = index;
    const column = line === entry.source.line ? entry.source.column : 1;
    const origin = (start: number, end: number): Origin => ({
      id: entry.id + "@" + start,
      parent: row?.scope.id,
      entryId: entry.id,
      start,
      end,
      source: { path: entry.source.path, line, column: column + start - from },
      endColumn: column + end - from,
      scope,
      rank,
      branches: entry.branches ?? [],
    });
    const skip = (start: number, end: number) => {
      const gap = entry.text.slice(start, end);
      if (
        !gap.trim() ||
        /^\s*(?:[-+*•]|\d+[.)])\s+(?:\[ \]\s+)?$/.test(gap) ||
        /^,?\s+(?:and|y|e)\s+(?:\*\*)?$/i.test(gap) ||
        gap.trim() === "**"
      )
        return;
      nodes.push({ ...origin(start, end), kind: "excluded" });
    };
    let cursor = Math.max(from, nodes.at(-1)?.end ?? 0);
    // A heading may still enclose later prose, but only its immediate list is quantified.
    if (
      list &&
      (row
        ? !row.item || !row.guards.includes(list.scope) || (!row.list && startsQuantifier(row))
        : !checkedListItem(raw) && /^\S/.test(raw))
    )
      list = undefined;
    if (row?.header) {
      const headerDomain = domain && quantifiedHeader(row);
      if (headerDomain) quantifierScopes.add(row.scope);
      if (!list && row.introducesList && headerDomain && headerDomain === domain) {
        // A standalone condition may introduce the quantifier at its own indentation.
        const prev = passages.get(line - 1);
        const outer =
          prev?.header &&
          prev.scope.guarded &&
          !prev.heading &&
          !prev.list &&
          prev.indent === row.indent &&
          !row.guards.includes(prev.scope)
            ? [prev.scope]
            : [];
        list = { scope: row.scope, outer };
      } else if (
        (!domain || list || quantifiedBody(row.line.replaceAll("**", ""), domain) !== undefined) &&
        row.scope.guarded &&
        !row.scope.condition
      ) {
        const position = origin(row.index, row.scope.end);
        position.source = row.scope.source;
        nodes.push({ ...position, kind: "unresolved", reason: "ambiguous" });
        cursor = position.end;
      }
    } else if (row) {
      const active = list;
      const guards = active
        ? row.guards.flatMap((g) => (g === active.scope ? active.outer : [g]))
        : domain
          ? row.guards.filter((guard) => !quantifierScopes.has(guard))
          : row.guards;
      const blocked = guards.some(
        (g) => !g.condition || (g.kind === "list" && row.scope.kind !== "list"),
      );
      const next = passages.get(line + 1);
      const wraps = row.wraps && !(domain && startsQuantifier(next));
      const continued = row.continues && !(domain && startsQuantifier(row));
      const pending =
        domain &&
        next?.header &&
        !next.heading &&
        !next.list &&
        !quantifiedHeader(next) &&
        !/[.!?;](?:\*\*)?$/.test(row.line);
      const sentences = Array.from(proseSentences(row.line));
      let sentence = 0;
      const { clauses, abstentions } = analyzeClauses({
        ...entry,
        text:
          row.guardedIntro === undefined
            ? row.line
            : row.line.slice(0, row.guardedIntro).replace(/\*\*$/, "").trimEnd(),
        source: row.source,
      }, { prohibited: !!row.prohibition });
      for (const span of [...clauses, ...abstentions].sort(
        (a, b) => a.source.column - b.source.column,
      )) {
        const start = from + span.source.column - column;
        if (start < cursor) continue;
        const end = from + span.endColumn - column;
        skip(cursor, start);
        cursor = end;
        const pos = origin(start, end);
        const text = entry.text.slice(start, end);
        const reason = "reason" in span ? span.reason : "ambiguous";
        let masked = row.line.slice(start - row.index, end - row.index);
        if (domain && !list) {
          const body = quantifiedBody(masked, domain);
          if (!body) continue;
          masked = body;
        }
        const offset = start - row.index;
        while (sentences[sentence + 1]?.start <= offset) sentence++;
        const ambiguousBoundary = sentences[sentence]?.ambiguousBoundary;
        const opaque = masked.includes("\uFFFC");
        const unsupported =
          ambiguousBoundary ||
          unsupportedScope.test(masked) ||
          (domain &&
            ((row.list && offset === 2 && /^\*\*\p{L}+[.!]\*\*\s/u.test(row.line)) ||
              /\b(?:ask if|pregunta(?:r)? si|these|those|estos|estas|esos|esas)\b/i.test(
                sentences[sentence].text,
              )));
        const needsReview =
          reason !== "question" &&
          reason !== "dynamic" &&
          ((unsupported && directiveCue(masked.replace(/^[^,:]+[,:]\s+/, ""))) ||
            ((unsupported || ("reason" in span && reason === "ambiguous")) &&
              directiveCue(masked)));
        let reading: ParsedReading | undefined =
          opaque || unsupported
            ? undefined
            : domain && !active
              ? reason === "question" || reason === "dynamic"
                ? undefined
                : single(entry, masked) ?? extend(entry, masked)
              : "action" in span
                ? span
                : reason === "question" || reason === "dynamic"
                  ? undefined
                  : extend(entry, text);
        const leading = !offset || (offset === 2 && row.line.startsWith("**"));
        const previous = nodes.at(-1);
        const adjacent = previous?.parent === pos.parent && previous?.kind !== "excluded";
        const continues = continued && leading;
        // Joined actions share the restriction on their sentence.
        let wrapped =
          (continued && offset < (sentences[1]?.start ?? row.line.length)) ||
          ((wraps || pending) && offset >= sentences.at(-1)!.start);
        if (
          wraps &&
          reading &&
          !blocked &&
          (!continued || sentences.length > 1) &&
          offset === sentences.at(-1)?.start &&
          end === row.index + row.line.length
        ) {
          const joined = continuation(entry, row, masked, end, next);
          if (joined) {
            masked = joined.text;
            reading = joined.reading;
            pos.end = cursor = joined.end;
            pos.endColumn = joined.endColumn;
            wrapped = false;
          }
        }
        let reference = referenceCue(
          reading?.temporal?.event ? reading.command ?? masked : masked,
          !!previous || pos.end !== end,
        );
        if (reading?.targetClitic) reference = "pronoun";
        if (!opaque && !unsupported && !wrapped && !blocked && reference) {
          const bound = internalReference(entry, masked, !!row.prohibition);
          if (bound) {
            reading = bound;
            reference = undefined;
          }
        }
        if (previous && adjacent)
          relations.push({
            kind: continues ? "continues" : reference ? "refers" : "follows",
            from: pos.id,
            to: previous.id,
          });
        else if (
          previous?.kind === "directive" &&
          reference &&
          !offset &&
          !reading?.conditions.length &&
          !reading?.temporal &&
          /^[ \t]*\r?\n[ \t]*\r?\n[ \t]*$/.test(entry.text.slice(previous.end, start))
        ) {
          const prior = passages.get(previous.source.line)!;
          if (paragraphCandidate(previous, prior.scope, row, masked, reading?.action))
            relations.push({ kind: "candidate", from: pos.id, to: previous.id });
        }
        pos.passage = { offset: row.offset + offset, leading };
        const complete = (!row.item?.dependent || (!!row.prohibition && pos.end !== end)) &&
          !opaque && !wrapped && !reference;
        pos.independent = !domain && !guards.length && !row.prohibition && complete;
        if (
          semantic &&
          !reading &&
          reason === "ambiguous" &&
          !holes &&
          !blocked &&
          complete &&
          !ambiguousBoundary &&
          sentences[sentence]?.start === offset &&
          sentences[sentence].text === text
        )
          reading = readGuard(entry, text);
        if (!reading && unsupported && pos.independent && reason === "ambiguous")
          reading = parsePrerequisite(masked);
        if (row.prohibition && (!complete || !("action" in span) || reading?.norm !== "mustNot"))
          reading = undefined;
        for (const guard of guards)
          relations.push({ kind: "inherits", from: pos.id, to: guard.id });
        if (reading && !blocked && !wrapped && !reference) {
          const { command: _command, targetClitic: _targetClitic, ...rule } = reading;
          nodes.push({
            ...rule,
            ...pos,
            kind: "directive",
            guardSource: row.prohibition ?? guards.at(-1)?.source,
            conditions: [...guards.map((g) => g.condition!), ...reading.conditions],
          });
        } else if (!guards.length && reason === "unsupported" && facts.has(text))
          nodes.push({ ...pos, kind: "fact" });
        else {
          nodes.push({ ...pos, kind: "unresolved", reason });
          const dependent =
            (wrapped || reference || blocked) &&
            (reading ||
              reference === "imperative" ||
              (reason !== "question" && reason !== "dynamic" && directiveCue(masked)));
          if (dependent || needsReview || reviewCues(masked).length)
            review(guards.find((g) => !g.condition)?.source ?? pos.source);
        }
      }
      if (
        row.guardedIntro !== undefined &&
        (!domain ||
          active ||
          quantifiedBody(row.line.slice(row.guardedIntro).replaceAll("**", ""), domain) !== undefined)
      ) {
        const start = row.index + row.guardedIntro;
        const end = row.index + row.line.length;
        skip(cursor, start);
        const position = origin(start, end);
        position.source = row.scope.source;
        nodes.push({ ...position, kind: "unresolved", reason: "ambiguous" });
        if (!row.scope.condition) review(position.source);
        cursor = end;
      }
    }
    skip(cursor, from + raw.trimEnd().length);
    line++;
    index += raw.length + 1;
  }
  const coverage = {
    directive: 0,
    fact: 0,
    excluded: 0,
    unresolved: 0,
    holes: Math.max(entry.holes, holes),
  };
  for (const node of nodes) coverage[node.kind]++;
  return { nodes, diagnostics, coverage, scopes, relations };
}

export interface PromptDomain {
  domain: string;
  items: readonly { id: string; facts: Readonly<Record<string, boolean>> }[];
}

export function analyzeEach(
  entry: Entry,
  { domain, items }: PromptDomain,
  options: CompileOptions = {},
) {
  if (items.length > 64) throw new RangeError("Expected at most 64 items.");
  if (!domain.trim()) throw new TypeError("Expected a domain.");
  const ids = new Set<string>();
  const compiled = compile(entry, options, { domain });
  const rules = compiled.nodes.filter((node) => node.kind === "directive");
  const unresolved = compiled.nodes.filter((node) => node.kind === "unresolved");
  return items.map(({ id, facts }) => {
    if (!id.trim() || ids.has(id)) throw new TypeError("Expected distinct nonempty item IDs.");
    ids.add(id);
    if (Object.values(facts).some((value) => typeof value !== "boolean"))
      throw new TypeError("Expected boolean facts.");
    const nodes: DirectiveNode[] = [];
    for (const rule of rules) {
      if (rule.conditions.some((c) => Object.hasOwn(facts, c.atom) && facts[c.atom] !== c.positive))
        continue;
      nodes.push({
        ...rule,
        conditions: rule.conditions.filter((c) => !Object.hasOwn(facts, c.atom)),
      });
    }
    return { id, nodes, unresolved, analysis: analyzeProgram(nodes) };
  });
}
