import type { Branch, Diagnostic, Entry, Location } from "./catalog.ts";
import {
  analyzeClauses,
  proseLines,
  isActionVerb,
  type Abstention,
  type Clause,
} from "./clauses.ts";
import { directiveCue, reviewCues } from "./turns.ts";
import { lines } from "./markdown.ts";

export interface CompileOptions {
  scope?: string;
  rank?: number;
  facts?: readonly string[];
}

interface Origin {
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
    /^(?:no|not|never|nunca|forget|avoid|be|have|need|must|can|may|should|only|always|also|just|ever|stop|fail|olvides|evites|dejes|solo|siempre|haber|ser|estar)$|(?:ing|ly|mente)$/.test(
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

function reference(value: string, relation: Temporal["relation"]): Temporal {
  const [first, ...rest] = value.replace(/^you /i, "").split(" ");
  const word = first.toLowerCase();
  const base = word.replace(/ing$/, "");
  const forms = base === word ? [word] : [base, base + "e", base.replace(/(.)\1$/, "$1")];
  const verb = forms.find(isActionVerb);
  if (
    verb &&
    relation !== "until" &&
    !/\b(?:is|are|has|was|were|failed|succeeded|es|son|ha)\b/i.test(value)
  )
    return { relation, action: [verb, ...rest].join(" "), event: false };
  return { relation, action: value, event: true };
}

function extend(entry: Entry, sentence: string): Reading | undefined {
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
  if (parsed) return { ...parsed, temporal: reference(target, relation) };
}

const unsupportedScope =
  /\b(?:only (?:if|when|after|before)|s[oó]lo (?:si|cuando|después de|antes de)|for (?:each|every)|(?:para|por) cada)\b/i;

interface Header {
  source: Location;
  condition?: Clause["conditions"][number];
  used: boolean;
  heading: boolean;
}

export function compilePrompt(entry: Entry, options: CompileOptions = {}): CompiledPrompt {
  const { scope = entry.id, rank = 0 } = options;
  if (!Number.isSafeInteger(rank) || rank < 0) throw new RangeError("Expected a nonnegative rank.");
  const nodes: PromptNode[] = [];
  const diagnostics: Diagnostic[] = [];
  function review(source: Location) {
    diagnostics.push({
      code: "compiler.review",
      severity: "warning",
      message: "Review the unclassified instruction.",
      source,
    });
  }
  const facts = new Set(options.facts);
  const visible = new Map(Array.from(proseLines(entry), (row) => [row.source.line, row]));
  const headings = new Map<number, number>();
  for (const { line, index } of lines({ text: entry.text, path: entry.source.path })) {
    const marker = /^ {0,3}#{1,6}\s+/.exec(line);
    if (marker) headings.set(index, marker[0].length);
  }
  let holes = 0;
  for (const { line } of visible.values()) holes += line.match(/\{\{|\$\{/g)?.length ?? 0;
  let line = entry.source.line;
  let index = 0;
  let header: Header | undefined;
  let blank = false;
  for (const raw of entry.text.split("\n")) {
    const row = visible.get(line);
    const from = index;
    const column = line === entry.source.line ? entry.source.column : 1;
    const origin = (start: number, end: number): Origin => ({
      id: entry.id + "@" + start,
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
    const list = /^\s*(?:[-+*•]|\d+[.)])\s+/.test(raw);
    const prefix = headings.get(from) ?? 0;
    const heading = prefix > 0;
    if (heading || (blank && !list && raw.trim() && header?.used && !header.heading))
      header = undefined;
    blank = !raw.trim();
    const title = (heading ? raw.slice(prefix) : (row?.line ?? "")).replaceAll("**", "").trim();
    const unsupportedHeader = title.search(unsupportedScope) === 0 || title.search(timing) === 0;
    if (
      (heading || /[,:]$/.test(title)) &&
      (unsupportedHeader ||
        /^(?:(?:if|when|si|cuando|unless|salvo que|a menos que) |else\b|otherwise\b|en otro caso\b|de lo contrario\b)/i.test(
          title,
        ))
    ) {
      // Read the header with an inert placeholder. No placeholder enters the tree.
      const probe = unsupportedHeader
        ? undefined
        : single(entry, title.replace(/[,:]$/, "") + ", publish.");
      const position = origin(row?.index ?? from + prefix, from + raw.trimEnd().length);
      header = {
        used: false,
        heading,
        source: position.source,
        condition: !list && probe?.conditions.length === 1 ? probe.conditions[0] : undefined,
      };
      if (!header.condition) {
        if (unsupportedHeader) review(position.source);
        nodes.push({ ...position, kind: "unresolved", reason: "ambiguous" });
        cursor = position.end;
      }
    } else if (row) {
      if (header && list) header.used = true;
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
        const reading =
          opaque || unsupported
            ? undefined
            : "action" in span
              ? span
              : reason === "question" || reason === "dynamic"
                ? undefined
                : extend(entry, text);
        if (reading && !header) nodes.push({ ...reading, ...pos, kind: "directive" });
        else if (reading && list && header?.condition) {
          nodes.push({
            ...reading,
            ...pos,
            kind: "directive",
            guardSource: header.source,
            conditions: [header.condition, ...reading.conditions],
          });
        } else if (!header && reason === "unsupported" && facts.has(text))
          nodes.push({ ...pos, kind: "fact" });
        else {
          nodes.push({ ...pos, kind: "unresolved", reason });
          if (needsReview || reviewCues(masked).length) review(pos.source);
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
  return { nodes, diagnostics, coverage };
}
