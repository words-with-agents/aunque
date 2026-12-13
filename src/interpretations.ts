import type { Location } from "./catalog.ts";
import { startsWithGuard } from "./clauses.ts";
import { evaluate, type Decision, type Policy } from "./logic.ts";
import type { PassageRule } from "./passages.ts";
import type { InstructionRow } from "./tables.ts";

type Limit = Extract<PassageRule, { kind: "limit" }>;
export interface InterpretationOptions {
  /** A reviewed identity link. It does not assert a fresh action for each intervention. */
  bindings?: readonly { scope: string; actor: string; action: string; object: string }[];
}

type Force = "binding" | "usual";
export interface Interpretation {
  kind: "frequency" | "phase" | "occurrences";
  scope: string;
  source: Location;
  related: Location;
  actor?: string;
  condition?: string;
  request?: string;
  excess?: { pass: string; occurrence: number };
  readings: { id: Force; policy: Policy; decisions: Decision[] }[];
  witness?: { reading: number; scenario: string };
}

function compare(
  guard: PassageRule,
  sequence: InstructionRow | PassageRule,
  kind: Interpretation["kind"],
  action: string,
  scenarios: string[],
  forbidden: string[],
  required: string[],
): Interpretation {
  const { scope, source } = guard;
  const forces: Force[] = ["binding"];
  if (sequence.kind === "order" && sequence.modality === "usual") forces.push("usual");
  const readings = forces.map((id) => {
    const policy: Policy = {
      action,
      scenarios: scenarios.map((id) => ({ id, inScope: true })),
      rules: [
        { id: "guard", source, norm: "mustNot", cases: forbidden, rank: guard.rank },
        {
          id: "sequence",
          source: sequence.source,
          norm: "must",
          cases: id === "binding" ? required : [],
          rank: sequence.rank,
        },
      ],
    };
    return { id, policy, decisions: evaluate(policy) };
  });
  const result: Interpretation = { scope, source, related: sequence.source, kind, readings };
  if (sequence.kind === "order") result.request = sequence.condition;
  const conflict = readings[0].decisions.find((d) => d.status === "conflict");
  if (conflict) result.witness = { reading: 0, scenario: conflict.scenario };
  return result;
}

/** First violation in a trace of actual events for this action, object and scope. */
export function frequencyViolation(
  limit: Limit,
  trace: readonly { actor: string; pass: string }[],
) {
  const counts = new Map<string, number>();
  for (const [index, { actor, pass }] of trace.entries()) {
    if (!actor.trim() || !pass.trim()) throw new TypeError("Identify each actor and pass.");
    if (limit.identity === "named" && limit.object !== actor) continue;
    const key = JSON.stringify([actor, pass]);
    const count = (counts.get(key) ?? 0) + 1;
    if (count > limit.maximum) return index;
    counts.set(key, count);
  }
}

function hasLeadingGuard(text: string) {
  return startsWithGuard(text.replace(/^only\s+/i, "")) || /^(?:before|after|until)\s/i.test(text);
}

// Require an explicit repetition of the same subject. A mention in another step is not an event.
function repeatedActors(row: InstructionRow) {
  const seen = new Set<string>();
  const repeated = new Set<string>();
  for (const { text } of row.steps) {
    if (hasLeadingGuard(text)) break;
    const again = /^(.+) again$/.exec(text);
    if (again && seen.has(again[1])) repeated.add(again[1]);
    seen.add(text);
    for (let on = text.indexOf(" on ", 1); on !== -1; on = text.indexOf(" on ", on + 1))
      seen.add(text.slice(0, on));
  }
  return repeated;
}

/** Pairwise interpretations, conditioned on the cited request and any first-step guard. */
export function analyzeInterpretations(
  passages: readonly PassageRule[],
  rows: readonly InstructionRow[],
  options: InterpretationOptions = {},
) {
  return inspectInterpretations(passages, rows, options).pairs;
}

/** Missing identity links are review sites, never assumptions for a policy. */
export function inspectInterpretations(
  passages: readonly PassageRule[],
  rows: readonly InstructionRow[],
  { bindings = [] }: InterpretationOptions = {},
) {
  const results: Interpretation[] = [];
  const unbound: { source: Location; related: Location }[] = [];
  const evidence = Map.groupBy([...passages, ...rows], (p) => p.scope);
  for (const guard of passages) {
    if (!guard.scope.trim() || (guard.kind !== "advance" && guard.kind !== "limit")) continue;
    const actors = new Set<string>();
    if (guard.kind === "limit") {
      if (guard.identity === "named" && guard.action === "load") actors.add(guard.object);
      for (const b of bindings) {
        if (b.scope !== guard.scope || b.action !== guard.action || b.object !== guard.object)
          continue;
        if (guard.identity === "same" || guard.object === b.actor) actors.add(b.actor);
      }
    }
    for (const item of evidence.get(guard.scope)!) {
      if (guard.kind === "advance") {
        if (item.kind !== "order" || !item.startsAt) continue;
        // A leading guard can govern the jump itself. A qualifier after a step is local.
        const next = item.steps.find(
          (s) => hasLeadingGuard(s.text) || /^\d+$/.test(s.text),
        );
        if (next?.text !== String(item.startsAt + 1)) continue;
        const cases = ["blocked", "satisfied"];
        const pair = compare(guard, item, "phase", "advance", cases, ["blocked"], cases);
        results.push({ ...pair, condition: guard.condition });
      } else if (item.kind === "occurrences") {
        if (item.per !== guard.per || item.action !== guard.action) continue;
        const excess = item.counts.find((c) => c.count > guard.maximum);
        if (guard.identity === "named" ? item.object !== guard.object : !actors.has(item.object)) {
          if (guard.identity === "same" && excess)
            unbound.push({ source: guard.source, related: item.source });
          continue;
        }
        const pair = compare(
          guard,
          item,
          "occurrences",
          guard.action,
          ["required"],
          excess ? ["required"] : [],
          ["required"],
        );
        if (excess) pair.excess = { pass: excess.id, occurrence: guard.maximum + 1 };
        results.push({ ...pair, actor: item.object });
      } else if (guard.maximum === 1 && (item.kind === "repeat" || item.kind === "order")) {
        const repeated = item.kind === "repeat" ? [item.actor] : repeatedActors(item);
        for (const actor of repeated) {
          if (!actors.has(actor)) {
            if (guard.identity === "same" && /^[A-Z][\w-]*$/.test(actor))
              unbound.push({ source: guard.source, related: item.source });
            continue;
          }
          const pair = compare(
            guard,
            item,
            "frequency",
            guard.action,
            ["fresh.same", "fresh.different", "reuse.same", "reuse.different"],
            ["fresh.same", "reuse.same"],
            ["fresh.same", "fresh.different"],
          );
          results.push({
            ...pair,
            actor,
            condition: item.kind === "repeat" ? item.condition : undefined,
          });
        }
      }
    }
  }
  return { pairs: results, unbound };
}

export interface InterpretationAssumptions {
  sequence?: Force;
  /** Whether the prerequisite for advancing to the next phase holds. */
  satisfied?: boolean | null;
  load?: "fresh" | "reuse" | "unknown";
  pass?: "same" | "different" | "unknown";
}

/** Missing assumptions range over all readings. A gap does not create an obligation. */
export function interpretationStatus(
  pair: Interpretation,
  { sequence, satisfied, load, pass }: InterpretationAssumptions = {},
) {
  const outcomes = new Set<boolean>();
  for (const reading of pair.readings) {
    if (sequence && reading.id !== sequence) continue;
    for (const { scenario, status } of reading.decisions) {
      if (pair.kind === "phase" && satisfied != null && (scenario === "satisfied") !== satisfied)
        continue;
      if (pair.kind === "frequency") {
        const [action, boundary] = scenario.split(".");
        if (load && load !== "unknown" && action !== load) continue;
        if (pass && pass !== "unknown" && boundary !== pass) continue;
      }
      outcomes.add(status === "conflict");
    }
  }
  if (outcomes.size !== 1) return "undetermined";
  if (!outcomes.has(true)) return "compatible";
  return pair.kind === "occurrences" ? "conflict" : "conditional_conflict";
}
