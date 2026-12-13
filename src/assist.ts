import { isDeepStrictEqual } from "node:util";
import { visit } from "jsonc-parser";
import type { Entry } from "./catalog.ts";
import { analyzeClauses, type ClauseCondition } from "./clauses.ts";
import { compilePrompt, type CompileOptions, type DirectiveNode } from "./compiler.ts";
import { norms, type Norm } from "./logic.ts";

export interface DirectiveRequest {
  start: number;
  text: string;
  consent: true;
  provide: (text: string) => Promise<string>;
}

export interface DirectiveProposal {
  readonly start: number;
  readonly text: string;
  readonly action: string;
  readonly norm: Norm;
  readonly conditions: readonly Readonly<ClauseCondition>[];
}

const pending = new WeakMap<
  DirectiveProposal,
  {
    entry: Entry;
    options: CompileOptions;
    rule: DirectiveNode;
  }
>();

function invalid(): never {
  throw new TypeError("Invalid directive proposal.");
}

function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    invalid();
}

function decode(response: string, text: string) {
  if (typeof response !== "string" || response.length > 4096) invalid();
  const data: unknown = JSON.parse(response);
  fields(data, ["norm", "action", "conditions"]);
  const norm = norms.find((n) => n === data.norm);
  if (!norm || !Array.isArray(data.conditions) || data.conditions.length > 8) invalid();
  // JSON.parse keeps the last value for duplicate keys. Count the original properties too.
  let count = 0;
  visit(response, {
    onObjectProperty() {
      count++;
    },
  });
  if (count !== 3 + 3 * data.conditions.length) invalid();
  const spans: [number, number][] = [];
  function quote(span: unknown) {
    if (!Array.isArray(span) || span.length !== 2 || !span.every(Number.isSafeInteger)) invalid();
    const [a, b] = span;
    if (a < 0 || a >= b || b > text.length || spans.some(([l, r]) => l < b && a < r)) invalid();
    const words = text.slice(a, b);
    if (
      !words.isWellFormed() ||
      words.trim() !== words ||
      !/\p{L}/u.test(words) ||
      /[\p{L}\p{M}\p{N}_]$/u.test(text.slice(0, a)) ||
      /^[\p{L}\p{M}\p{N}_]/u.test(text.slice(b))
    )
      invalid();
    spans.push([a, b]);
    return words.normalize().replace(/\s+/g, " ");
  }
  const action = quote(data.action);
  const conditions = data.conditions.map((condition: unknown) => {
    fields(condition, ["atom", "positive", "exception"]);
    const { atom, positive, exception } = condition;
    if (typeof positive !== "boolean" || typeof exception !== "boolean") invalid();
    return { atom: quote(atom), positive, exception };
  });
  return { action, norm, conditions };
}

export async function proposeDirective(
  entry: Entry,
  { start, text, consent, provide }: DirectiveRequest,
  options: CompileOptions = {},
): Promise<DirectiveProposal> {
  const snapshot = structuredClone({ entry, options });
  const input = snapshot.entry;
  const selection = compilePrompt(input, snapshot.options).nodes.find((n) => n.start === start);
  if (
    consent !== true ||
    selection?.kind !== "unresolved" ||
    text.length > 4096 ||
    text !== input.text.slice(start, selection.end) ||
    /\{\{|\$\{|[¿?]|[,:]$/.test(text) ||
    /\b(?:before|after|until|antes de|después de|hasta que)\b/i.test(
      text.normalize().replace(/\*\*/g, "").replace(/\s+/g, " "),
    )
  )
    throw new TypeError("Select and authorize one unresolved instruction.");

  // A local reading cannot see a guard inherited from another line.
  const probe = input.text.slice(0, start) + "Publish." + input.text.slice(selection.end);
  const context = compilePrompt({ ...input, text: probe }, snapshot.options).nodes.find(
    (n) => n.start === start,
  );
  if (context?.kind !== "directive" || context.guardSource)
    throw new TypeError("Select an independent instruction.");

  let reading;
  try {
    reading = decode(await provide(text), text);
  } catch {
    // Errors from adapters and parsers may contain private text.
    invalid();
  }
  // Use the parser's canonical action for known verbs and the compiler's modal fallback for domain verbs.
  const { clauses, abstentions } = analyzeClauses({ ...input, text: reading.action });
  if (clauses.length) {
    const [clause] = clauses;
    if (
      clauses.length !== 1 ||
      abstentions.length ||
      clause.conditions.length ||
      clause.norm !== "must"
    )
      invalid();
    reading.action = clause.action;
  } else {
    const text = `You must ${reading.action}`;
    const { nodes: [node, ...rest] } = compilePrompt({ ...input, text });
    if (
      !rest.length &&
      node?.kind === "directive" &&
      node.start === 0 &&
      node.end === text.length &&
      node.norm === "must" &&
      !node.conditions.length &&
      !node.temporal
    )
      reading.action = node.action;
  }
  const proposal = Object.freeze({
    start,
    text,
    ...reading,
    conditions: Object.freeze(reading.conditions.map((c) => Object.freeze(c))),
  });
  const { reason: _, ...origin } = selection;
  pending.set(proposal, { ...snapshot, rule: { ...origin, kind: "directive", ...reading } });
  return proposal;
}

export function approveDirective(
  proposal: DirectiveProposal,
  entry: Entry,
  decision: { approved: true },
  options: CompileOptions = {},
): DirectiveNode {
  const state = pending.get(proposal);
  if (
    decision?.approved !== true ||
    !state ||
    !isDeepStrictEqual(state.entry, structuredClone(entry)) ||
    !isDeepStrictEqual(state.options, structuredClone(options))
  )
    throw new TypeError("Approval requires the original proposal and unchanged input.");
  pending.delete(proposal);
  return structuredClone(state.rule);
}
