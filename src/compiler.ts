import type { Branch, Diagnostic, Entry, Location } from "./catalog.ts";
import {
  analyzeClauses,
  isActionVerb,
  proseSentences,
  type Abstention,
  type Clause,
} from "./clauses.ts";
import { directiveCue, reviewCues } from "./turns.ts";
import {
  promptContext,
  referenceCue,
  unsupportedScope,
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

function single(entry: Entry, text: string) {
  const { clauses, abstentions } = analyzeClauses({ ...entry, text });
  return clauses.length === 1 && !abstentions.length ? clauses[0] : undefined;
}

// A mandatory modal can introduce a domain-specific verb absent from the imperative
// dictionary. Reuse the clause parser to check the rest of the grammar.
function modalAction(entry: Entry, text: string): Reading | undefined {
  const match =
    /^((?:(?:if|si|when|cuando|unless|salvo que) [^,:]+[,:] )?(?:(?:you )?(?:must(?: not)?|mustn['’]t|do not|don['’]t|never|have to|need not)|(?:no )?(?:debes|tienes que)|hay que|está prohibido) )(\p{L}+)(?= |$)/iu.exec(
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

const timing = /\b(before|after|until|antes de|después de|hasta que) /i;
const objectStart = /^(?:a|an|the|this|that|these|those|my|your|its|our|their|it|them)$/i;
const bareObject = /^(?:code|docs|documentation|files|logs|tests)$/i;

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

function extend(entry: Entry, sentence: string): (Reading & { command?: string }) | undefined {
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
  if (!left || /^(?:if |when |si |cuando |unless |salvo que ).*,$/i.test(left)) {
    const end = right.indexOf(",");
    if (end < 1) return;
    target = right.slice(0, end);
    command = (left + " " + right.slice(end + 1).trim()).trim();
  }
  if (
    !target ||
    timing.test(target) ||
    timing.test(command) ||
    /[,;:]|\b(?:and|or|but|unless|except|if|when|not|no|never|y|o|si|cuando|salvo|sin|nunca|then|luego)\b/i.test(
      target,
    )
  )
    return;
  const parsed = single(entry, command) ?? modalAction(entry, command);
  if (parsed)
    return { ...parsed, command, temporal: reference(entry, target, relation, marker.endsWith(" de")) };
}

export function compilePrompt(entry: Entry, options: CompileOptions = {}): CompiledPrompt {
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
  const { scopes, passages, holes } = promptContext(entry);
  const relations: PromptRelation[] = [];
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
    let cursor = from;
    if (row?.header) {
      if (row.scope.guarded && !row.scope.condition) {
        const position = origin(row.index, row.scope.end);
        position.source = row.scope.source;
        nodes.push({ ...position, kind: "unresolved", reason: "ambiguous" });
        cursor = position.end;
      }
    } else if (row) {
      const guards = row.guards;
      const blocked = guards.some(
        (g) => !g.condition || (g.kind === "list" && row.scope.kind !== "list"),
      );
      const sentences = row.continues || row.wraps ? Array.from(proseSentences(row.line)) : [];
      const { clauses, abstentions } = analyzeClauses({
        ...entry,
        text: row.line,
        source: row.source,
      });
      for (const span of [...clauses, ...abstentions].sort(
        (a, b) => a.source.column - b.source.column,
      )) {
        const start = from + span.source.column - column;
        const end = from + span.endColumn - column;
        skip(cursor, start);
        cursor = end;
        const pos = origin(start, end);
        const text = entry.text.slice(start, end);
        const reason = "reason" in span ? span.reason : "ambiguous";
        const masked = row.line.slice(start - row.index, end - row.index);
        const opaque = masked.includes("\uFFFC");
        const unsupported = unsupportedScope.test(masked);
        const needsReview =
          reason !== "question" &&
          reason !== "dynamic" &&
          ((unsupported && directiveCue(masked.replace(/^[^,:]+[,:]\s+/, ""))) ||
            ((unsupported || ("reason" in span && reason === "ambiguous")) &&
              directiveCue(masked)));
        const reading: (Reading & { command?: string }) | undefined =
          opaque || unsupported
            ? undefined
            : "action" in span
              ? span
              : reason === "question" || reason === "dynamic"
                ? undefined
                : extend(entry, text);
        const offset = start - row.index;
        const leading = !offset || (offset === 2 && row.line.startsWith("**"));
        const previous = nodes.at(-1);
        const adjacent = previous?.parent === pos.parent && previous?.kind !== "excluded";
        const continues = row.continues && leading;
        // Joined actions share the restriction on their sentence.
        const wrapped =
          (row.continues && offset < (sentences[1]?.start ?? row.line.length)) ||
          (row.wraps && offset >= sentences.at(-1)!.start);
        const reference = referenceCue(
          reading?.temporal?.event ? reading.command ?? masked : masked,
          !!previous,
        );
        if (previous && adjacent)
          relations.push({
            kind: continues ? "continues" : reference ? "refers" : "follows",
            from: pos.id,
            to: previous.id,
          });
        pos.passage = { offset: row.offset + offset, leading };
        pos.independent =
          !guards.length && !row.item?.dependent && !opaque && !wrapped && !reference;
        for (const guard of guards)
          relations.push({ kind: "inherits", from: pos.id, to: guard.id });
        if (reading && !blocked && !wrapped && !reference) {
          const { command: _command, ...rule } = reading;
          nodes.push({
            ...rule,
            ...pos,
            kind: "directive",
            guardSource: guards.at(-1)?.source,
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
