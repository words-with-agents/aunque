import { isDeepStrictEqual } from "node:util";
import { directive, invalid, parseReading, quoteReader } from "./reading-json.ts";
import type { Entry } from "./catalog.ts";
import { analyzeClauses, type ClauseCondition } from "./clauses.ts";
import { compilePrompt, type CompileOptions, type DirectiveNode } from "./compiler.ts";
import type { Norm } from "./logic.ts";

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
    reading = directive(parseReading(await provide(text)), quoteReader(text));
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
