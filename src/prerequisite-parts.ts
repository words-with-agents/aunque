import type { Entry, Source } from "./catalog.ts";
import { compileExceptions } from "./compiler.ts";
import { hasLiteralSource } from "./literal-source.ts";
import { prerequisite, triagePrerequisites } from "./triage.ts";

export interface PrerequisitePart {
  kind:
    | "action"
    | "pronoun"
    | "marker"
    | "condition"
    | "and"
    | "or"
    | "open"
    | "close"
    | "unless"
    | "separator"
    | "end"
    | "space"
    | "opaque";
  text: string;
  start: number;
  end: number;
}

export type PrerequisiteIssue =
  | "opaque"
  | "mixed-connectors"
  | "unbalanced"
  | "missing-operand"
  | "multiple-markers"
  | "ambiguous-boundary"
  | "multiple-exceptions";

function leadingSeparator(body: string, from: number) {
  let depth = 0;
  for (let index = from; index < body.length; index++) {
    const character = body[index];
    if (character === "(") depth++;
    else if (character === ")" && depth) depth--;
    else if (!depth && (character === "," || character === ":")) return index;
  }
  return -1;
}

export function decomposePrerequisite(entry: Entry, start: number, source?: Source) {
  if ("origins" in entry || !hasLiteralSource(entry, source)) return;
  return splitPrerequisite(entry, start, compileExceptions(entry));
}

export function splitPrerequisite(
  entry: Entry,
  start: number,
  compiled: ReturnType<typeof compileExceptions>,
  isCondition = clearCondition,
) {
  const reading = triagePrerequisites(entry, compiled).find(
    ({ index }) => compiled.nodes[index].start === start,
  );
  if (!reading || reading.kind === "exception") return;
  const { end, parent, passage } = compiled.nodes[reading.index];
  const scope = compiled.scopes.find((s) => s.id === parent)!;
  const offset = passage!.offset;
  const boundary = offset + end - start;
  const masked = scope.text.slice(offset, boundary);
  if (!/[.!?;][*_]*$/.test(masked) && scope.text[boundary] === "\n") return;
  const text = entry.text.slice(start, end);
  const parts: PrerequisitePart[] = [];
  const issues = new Set<PrerequisiteIssue>();
  let cursor = 0;
  function take(kind: PrerequisitePart["kind"], until: number) {
    if (until <= cursor) return;
    parts.push({
      kind,
      text: text.slice(cursor, until),
      start: start + cursor,
      end: start + until,
    });
    cursor = until;
  }
  function phrase(kind: "action" | "condition", until: number) {
    const raw = text.slice(cursor, until);
    take("space", cursor + raw.length - raw.trimStart().length);
    const value = raw.trim();
    if (/[,:]/.test(value)) issues.add("ambiguous-boundary");
    const pronoun = kind === "action" && /(?<!\S)(?:it|them)$/i.exec(value);
    if (pronoun) {
      const from = cursor + pronoun.index;
      take(kind, cursor + value.slice(0, pronoun.index).trimEnd().length);
      take("space", from);
      take("pronoun", cursor + pronoun[0].length);
    } else take(kind, cursor + value.length);
    take("space", until);
  }
  const marker = prerequisite.exec(text);
  const body = text.replace(/[.!;]$/, "");
  if (!marker || masked !== text || /[^a-z0-9\s(),:'’-]|(?<![a-z])['’]|['’](?![a-z])/i.test(body)) {
    take("opaque", text.length);
    issues.add("opaque");
    return { start, end, parts, issues: [...issues] };
  }
  if (compiled.uncertain.has(start)) issues.add("ambiguous-boundary");
  let depth = 0;
  for (const [paren] of body.matchAll(/[()]/g)) {
    if (paren === "(") depth++;
    else if (depth) depth--;
    else issues.add("unbalanced");
  }
  if (depth) issues.add("unbalanced");
  function region(role: "action" | "condition", until: number) {
    const tokens = /(?<![\w-])(?:and|or|unless)(?![\w-])|[()]/gi;
    tokens.lastIndex = cursor;
    let actionDepth = 0;
    for (const token of body.slice(0, until).matchAll(tokens)) {
      const word = token[0].toLowerCase();
      if (role === "action") {
        if (word === "(") actionDepth++;
        else if (word === ")" && actionDepth) actionDepth--;
        if (word !== "unless") continue;
        if (actionDepth) {
          issues.add("ambiguous-boundary");
          continue;
        }
      }
      phrase(role, token.index);
      const kind =
        word === "and" || word === "or" || word === "unless"
          ? word
          : word === "("
            ? "open"
            : "close";
      take(kind, cursor + word.length);
      role = "condition";
    }
    if (actionDepth && until < body.length) issues.add("ambiguous-boundary");
    phrase(role, until);
  }
  region("action", marker.index);
  if (parts.some((p) => p.kind === "unless")) issues.add("ambiguous-boundary");
  take("marker", cursor + marker[0].length);
  if (prerequisite.test(body.slice(cursor))) issues.add("multiple-markers");
  const separator = !marker.index ? leadingSeparator(body, cursor) : -1;
  region("condition", separator < 0 ? body.length : separator);
  if (separator >= 0) {
    take("separator", cursor + 1);
    region("action", body.length);
  }
  take("end", text.length);
  checkGroups(parts, issues, isCondition);
  return { start, end, parts, issues: [...issues] };
}

function clearCondition(text: string) {
  return (
    /^(?:not\s+)?(?:[a-z]+ed|paid|ready|late|due|open|pending|complete|valid|available)$/i.test(text) ||
    /\S\s+(?:(?:is|are|has|have|was|were|can|must|will)(?:n['’]t)?\s+\S|(?:pass|fail|succeed|arrive|exist)(?:s|ed)?$)/i.test(text)
  );
}

// Each pair of parentheses and the exception have their own connective.
function checkGroups(
  parts: PrerequisitePart[],
  issues: Set<PrerequisiteIssue>,
  isCondition: (text: string) => boolean,
) {
  const groups = [""];
  let operand = false;
  let exception = false;
  const tokens = parts.filter(({ kind }) => kind !== "space");
  for (const [index, { kind }] of tokens.entries()) {
    if (kind === "condition" || kind === "open") {
      if (operand) issues.add("ambiguous-boundary");
      if (kind === "open") groups.push("");
      operand = kind === "condition";
    } else if (kind === "close") {
      if (!operand) issues.add("missing-operand");
      if (groups.length > 1) groups.pop();
    } else if (kind === "and" || kind === "or" || kind === "unless") {
      if (!operand) issues.add("missing-operand");
      operand = false;
      if (kind === "unless") {
        if (exception) issues.add("multiple-exceptions");
        if (groups.length > 1) issues.add("ambiguous-boundary");
        exception = true;
        groups[groups.length - 1] = "";
      } else {
        const left = tokens[index - 1];
        const right = tokens[index + 1];
        if (
          (left?.kind === "condition" && !isCondition(left.text)) ||
          (right?.kind === "condition" && !isCondition(right.text))
        ) issues.add("ambiguous-boundary");
        if (groups.at(-1) && groups.at(-1) !== kind) issues.add("mixed-connectors");
        groups[groups.length - 1] = kind;
      }
    }
  }
  if (!operand || !parts.some((p) => p.kind === "action")) issues.add("missing-operand");
}
