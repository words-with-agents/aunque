import { approvals } from "./approval.ts";
import { invalid, parseReading } from "./reading-json.ts";
import { validateDirectives } from "./protocol.ts";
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
  /** The other commands of a compound sentence. They share the conditions and need their own approval. */
  readonly rest?: readonly DirectiveProposal[];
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
    /\{\{|\$\{|\?|[,:]$/.test(text) ||
    /\b(?:before|after|until)\b/i.test(
      text.normalize().replace(/\*\*/g, "").replace(/\s+/g, " "),
    )
  )
    throw new TypeError("Select and authorize one unresolved instruction.");

  const inherited = scope.flatMap((c) => (c.condition ? [c.condition] : []));
  if (!selection.independent && !inherited.length)
    throw new TypeError("Select an independent instruction.");

  let readings: ReturnType<typeof validateDirectives>;
  try {
    readings = validateDirectives(parseReading(await provide(text)), text);
  } catch {
    // Errors from adapters and parsers may contain private text.
    invalid();
  }
  const { reason: _, ...origin } = selection;
  const guard = scope.findLast((c) => c.condition);
  function make(reading: (typeof readings)[number], part: number, rest: DirectiveProposal[] = []) {
    const conditions = [...inherited, ...reading.conditions];
    const proposal = Object.freeze({
      start,
      text,
      ...reading,
      conditions: Object.freeze(conditions.map((c) => Object.freeze(c))),
      ...(rest.length && { rest: Object.freeze(rest) }),
    });
    pending.set(proposal, {
      ...snapshot,
      rule: {
        ...origin,
        id: part ? `${origin.id}.${part}` : origin.id,
        kind: "directive",
        ...reading,
        conditions,
        ...(guard && { guardSource: guard.source }),
      },
    });
    return proposal;
  }
  return make(
    readings[0],
    0,
    readings.slice(1).map((reading, i) => make(reading, i + 1)),
  );
}
