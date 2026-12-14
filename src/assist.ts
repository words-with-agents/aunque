import { approvals } from "./approval.ts";
import { invalid, parseReading } from "./reading-json.ts";
import { validateDirective } from "./protocol.ts";
import type { Entry } from "./catalog.ts";
import type { ClauseCondition } from "./clauses.ts";
import { compilePrompt, type CompileOptions } from "./compiler.ts";
import type { ScopeCitation } from "./context.ts";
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

const { pending, approve: approveDirective } = approvals<DirectiveProposal>();
export { approveDirective };

export function proposeDirective(
  entry: Entry,
  request: DirectiveRequest,
  options: CompileOptions = {},
) {
  return proposeReading(entry, request, options);
}

// Only the coordinator can supply guards from the selected passage.
export async function proposeReading(
  entry: Entry,
  { start, text, consent, provide }: DirectiveRequest,
  options: CompileOptions,
  scope: readonly ScopeCitation[] = [],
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

  const inherited = scope.flatMap((c) => (c.condition ? [c.condition] : []));
  if (!selection.independent && !inherited.length)
    throw new TypeError("Select an independent instruction.");

  let reading;
  try {
    reading = validateDirective(parseReading(await provide(text)), text);
  } catch {
    // Errors from adapters and parsers may contain private text.
    invalid();
  }
  reading.conditions.unshift(...inherited);
  const proposal = Object.freeze({
    start,
    text,
    ...reading,
    conditions: Object.freeze(reading.conditions.map((c) => Object.freeze(c))),
  });
  const { reason: _, ...origin } = selection;
  const guard = scope.findLast((c) => c.condition);
  pending.set(proposal, {
    ...snapshot,
    rule: { ...origin, kind: "directive", ...reading, ...(guard && { guardSource: guard.source }) },
  });
  return proposal;
}
