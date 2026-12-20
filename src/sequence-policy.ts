import type { Location } from "./catalog.ts";
import { keyedClause, type Clause } from "./clauses.ts";
import { analyzeConflicts } from "./conflicts.ts";
import type { InterpretationOptions } from "./interpretations.ts";
import type { Decision, Policy } from "./logic.ts";
import type { SequenceEvent } from "./sequences.ts";

type Limit = Extract<SequenceEvent, { kind: "limit" }>;
type Request = Extract<SequenceEvent, { kind: "occurrences" }>;
type Reason = { event: SequenceEvent; first?: Request };

export interface SequenceGroup {
  policy: Policy;
  decisions: Decision[];
  atoms: string[];
  /** Indexed by the numeric rule id in each decision. */
  evidence: { source: Location; first?: Location }[];
  status: "compatible" | "conditional_conflict" | "conflict";
  witness?: {
    source: Location;
    first?: Location;
    related: Location;
    scenario: number;
    values: boolean[];
  };
}

// Group numbers are local to an event. Both premises must hold in a derived rule.
function combineConditions(first: Request, repeat: SequenceEvent) {
  let next = 0;
  return [first, repeat].flatMap(({ conditions }) => {
    const groups = new Map<number, number>();
    return conditions.map((condition) => {
      const { anyOf } = condition;
      if (anyOf === undefined) return condition;
      if (!groups.has(anyOf)) groups.set(anyOf, next++);
      return { ...condition, anyOf: groups.get(anyOf)! };
    });
  });
}

// The policy action is exceeding the cap, not performing the first action.
// A derived obligation can only claim the authority of its weakest premise.
function compare(reasons: Reason[]): SequenceGroup | undefined {
  const ranks = new Map<Clause, number>();
  const clauses = reasons.map(({ event, first }, i) => {
    const clause: Clause = {
      id: String(i),
      action: event.action,
      entryId: event.entryId,
      source: event.source,
      endColumn: event.source.column + event.end - event.start,
      norm: event.kind === "limit" ? "mustNot" : "must",
      conditions: first ? combineConditions(first, event) : event.conditions,
    };
    ranks.set(clause, first ? Math.min(first.rank, event.rank) : event.rank);
    return clause;
  });
  const { groups } = analyzeConflicts(clauses.map(keyedClause), {
    scope: () => reasons[0].event.scope,
    rank: (clause) => ranks.get(clauses[Number(clause.id)])!,
  });
  const group = groups[0];
  if (!group) return;
  const { policy, decisions } = group;
  const atoms = group.atoms.map(
    ({ clause, condition }) => clauses[clause].conditions[condition].atom,
  );
  const evidence = reasons.map(({ event, first }) => ({
    source: event.source,
    first: first?.source,
  }));
  const scenario = decisions.findIndex((d) => d.status === "conflict");
  if (scenario < 0) return { policy, decisions, atoms, evidence, status: "compatible" };
  const [cap, excess] = decisions[scenario].conflicts[0];
  const { source: related, first } = evidence[Number(excess)];
  return {
    policy,
    decisions,
    atoms,
    evidence,
    status: decisions.every((d) => d.status === "conflict") ? "conflict" : "conditional_conflict",
    witness: {
      source: evidence[Number(cap)].source,
      first,
      related,
      scenario,
      values: atoms.map((_, i) => Boolean(scenario & (1 << i))),
    },
  };
}

/** Join explicit repetitions within an entry. A shared scope may supply limits from other entries. */
export function analyzeSequences(
  events: readonly SequenceEvent[],
  { bindings = [] }: InterpretationOptions = {},
) {
  const groups: SequenceGroup[] = [];
  const limited: Location[] = [];
  const unbound: { source: Location; related: Location }[] = [];
  // The joint policy also decides priority for an otherwise unconditional pair.
  const subsumed: { source: Location; related: Location }[] = [];
  const buckets = Map.groupBy(events, (e) => JSON.stringify([e.scope, e.action, e.per]));
  for (const bucket of buckets.values()) {
    const { scope, action } = bucket[0];
    const limits = bucket.filter((e): e is Limit => e.kind === "limit");
    if (!scope.trim() || !limits.length || !bucket.some((e) => e.additive || e.conditions.length))
      continue;
    if (bucket.length > 256) {
      limited.push(limits[0].source);
      continue;
    }
    const counts = bucket.flatMap((event) =>
      event.kind === "limit" ? [] : event.counts.map(({ id, count }) => ({ event, id, count })),
    );
    const legacyActors = new Set(
      counts
        .filter(({ event, count }) => count > 1 && !event.conditions.length)
        .map(({ event }) => event.object),
    );
    const missing = new Map<Limit, Set<string>>();
    const covered = new Map<SequenceEvent, number>();
    const intervals = Map.groupBy(counts, ({ event, id }) =>
      JSON.stringify([event.entryId, event.object, id]),
    );
    for (const interval of intervals.values()) {
      const actor = interval[0].event.object;
      const excesses: Reason[] = [];
      const prior: Request[] = [];
      for (const { event, count } of interval.sort((a, b) => a.event.start - b.event.start)) {
        if (event.additive) {
          for (const first of prior) if (first.end <= event.start) excesses.push({ first, event });
        } else if (count > 1) excesses.push({ event });
        else prior.push(event);
        if (excesses.length > 256) break;
      }
      if (!excesses.length) continue;
      const applicable: Reason[] = [];
      for (const event of limits) {
        if (event.identity === "named") {
          if (event.object !== actor) continue;
        } else if (
          !bindings.some(
            (b) =>
              b.scope === scope &&
              b.action === action &&
              b.object === event.object &&
              b.actor === actor,
          )
        ) {
          if (!event.conditions.length && legacyActors.has(actor)) continue;
          const actors = missing.get(event) ?? new Set<string>();
          if (!actors.has(actor)) {
            unbound.push({ source: event.source, related: excesses[0].event.source });
            actors.add(actor);
            missing.set(event, actors);
          }
          continue;
        }
        applicable.push({ event });
      }
      if (!applicable.length) continue;
      const reasons = [...applicable, ...excesses];
      if (!reasons.some((r) => r.first || r.event.conditions.length)) continue;
      if (
        reasons.length > 256 ||
        applicable.some(({ event }) => event.kind === "limit" && event.maximum !== 1)
      ) {
        limited.push(applicable[0].event.source);
        continue;
      }
      const result = compare(reasons);
      if (!result) {
        limited.push(applicable[0].event.source);
        continue;
      }
      groups.push(result);
      // One direct statement can require excess counts in two different intervals.
      // Keep its legacy finding until both intervals have a joint policy.
      for (const { event, first } of excesses) {
        if (first || event.conditions.length || event.kind !== "occurrences") continue;
        covered.set(event, (covered.get(event) ?? 0) + 1);
        if (covered.get(event) !== event.counts.filter((c) => c.count > 1).length) continue;
        for (const { event: guard } of applicable)
          if (!guard.conditions.length && guard.rank === event.rank)
            subsumed.push({ source: guard.source, related: event.source });
      }
    }
  }
  return { groups, limited, unbound, subsumed };
}
