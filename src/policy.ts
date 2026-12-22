import type { Diagnostic, Location } from "./catalog.ts";
import { bool, encodeGuard, nat } from "./lean-guard.ts";
import type { Clause } from "./clauses.ts";
import type { DirectiveNode, PromptNode } from "./compiler.ts";
import {
  analyzeConflicts,
  rewordedNote,
  sameActionKey,
  type ConflictDiagnostic,
} from "./conflicts.ts";
import { findCycle } from "./cycle-search.ts";
import { guardGroups, guardHolds, type Guard } from "./guard-groups.ts";

interface Step {
  node: number;
  from: number;
  to: number;
  guard: Guard;
  blockers: Guard[];
}

export interface Cycle {
  atoms: { node: number; condition: number }[];
  values: boolean[];
  steps: Step[];
}

export type ProgramDiagnostic =
  | ConflictDiagnostic
  | (Diagnostic & {
      code: "logic.cycle" | "logic.temporal";
      related?: Location;
      cycle?: number;
    });

function guarded(node: DirectiveNode, index: number) {
  const conditions: Clause["conditions"] = [
    ...node.conditions.map((c) => ({ ...c, atom: JSON.stringify([c.key ?? c.atom]) })),
    ...node.branches.map(({ source: { path, line, column }, when }) => ({
      atom: JSON.stringify([path, line, column]),
      positive: when,
      exception: false,
    })),
  ];
  return { ...node, index, conditions, original: node.conditions };
}

type Rule = ReturnType<typeof guarded>;

// Search for one joint assignment per scope. The required action and its
// reference are distinct. An order only constrains a trace containing both.
function search(
  orders: Rule[],
  overrides: Rule[],
  same: (action: string) => string,
): Cycle | "limit" | undefined {
  if (orders.length > 256) return "limit";
  const actions = new Map<string, number>();
  function action(name: string) {
    if (!actions.has(name)) actions.set(name, actions.size);
    return actions.get(name)!;
  }
  const pairs = orders.map((rule) => {
    const other = rule.temporal!;
    const primary = action(same(rule.action)),
      target = action(same(other.action));
    return other.relation === "before" ? [primary, target] : [target, primary];
  });
  const prohibitions = overrides.filter((r) => actions.has(same(r.action)));
  const size = orders.length + prohibitions.length;
  if (size > 256) return "limit";
  const atoms: Cycle["atoms"] = [];
  const positions = new Map<string, number>();
  const guards = new Map<Rule, Guard>();
  for (const rule of [...orders, ...prohibitions]) {
    guards.set(
      rule,
      rule.conditions.map(({ atom, positive, anyOf }, condition) => {
        if (!positions.has(atom)) {
          positions.set(atom, atoms.length);
          atoms.push({ node: rule.index, condition });
        }
        const position = positions.get(atom)!;
        return anyOf === undefined ? [position, positive] : [position, positive, anyOf];
      }),
    );
  }
  if (atoms.length > 8 || 2 ** atoms.length * size ** 2 > 65536) return "limit";

  const steps = orders.map((rule, i) => {
    const [from, to] = pairs[i];
    const blockers = orders.filter(
      (other, j) => other.rank > rule.rank && pairs[j][0] === to && pairs[j][1] === from,
    );
    for (const other of prohibitions) {
      if (other.rank <= rule.rank) continue;
      if (
        same(other.action) === same(rule.action) ||
        (other.norm === "mustNot" && same(other.action) === same(rule.temporal!.action))
      )
        blockers.push(other);
    }
    return {
      node: rule.index,
      from,
      to,
      guard: guards.get(rule)!,
      blockers: blockers.map((r) => guards.get(r)!),
    };
  });
  const groups = new Map(Array.from(guards.values(), (g) => [g, guardGroups(g)]));
  for (let mask = 0; mask < 2 ** atoms.length; mask++) {
    const values = atoms.map((_, i) => Boolean(mask & (1 << i)));
    const holds = (guard: Guard) => guardHolds(groups.get(guard)!, mask);
    const cycle = findCycle(steps.filter((s) => holds(s.guard) && !s.blockers.some(holds)));
    if (cycle) return { atoms, values, steps: cycle };
  }
}

export interface ProgramOptions {
  /** Action texts a person reviewed as naming one action, exactly as the compiler reports them. */
  sameActions?: readonly (readonly string[])[];
}

export function analyzeProgram(nodes: readonly PromptNode[], options: ProgramOptions = {}) {
  const same = sameActionKey(options.sameActions);
  const obligations: Rule[] = [],
    orders: Rule[] = [];
  const diagnostics: ProgramDiagnostic[] = [];
  const cycles: Cycle[] = [];
  for (const [index, node] of nodes.entries()) {
    if (node.kind !== "directive") continue;
    const rule = guarded(node, index);
    if (!node.temporal) obligations.push(rule);
    else if (!node.temporal.event && node.temporal.relation !== "until" && node.norm === "must") {
      obligations.push(rule);
      orders.push(rule);
    } else
      diagnostics.push({
        code: "logic.temporal",
        severity: "warning",
        message: "Check the time constraint manually. It does not specify a strict action order.",
        source: node.source,
      });
  }
  const metadata = new Map<Clause, Rule>(obligations.map((rule) => [rule, rule]));
  const base = analyzeConflicts(obligations, {
    sameActions: options.sameActions,
    scope: (rule) => metadata.get(rule)!.scope,
    rank: (rule) => metadata.get(rule)!.rank,
    conditionText: (rule, i) => metadata.get(rule)!.original[i]?.atom,
    duplicateKey: (rule) => {
      const temporal = metadata.get(rule)!.temporal;
      return temporal && JSON.stringify([temporal.relation, same(temporal.action)]);
    },
  });
  diagnostics.push(...base.diagnostics);
  const overrides = Map.groupBy(
    obligations.filter((r) => r.norm === "mustNot" || r.norm === "needNot"),
    (r) => r.scope,
  );
  for (const [scope, rules] of Map.groupBy(orders, (r) => r.scope)) {
    const result = search(rules, overrides.get(scope) ?? [], same);
    if (result === "limit")
      diagnostics.push({
        code: "logic.limit",
        severity: "warning",
        source: rules[0].source,
        message: "Narrow the scope to check this order within the work limit.",
      });
    else if (result) {
      const first = result.steps[0],
        last = result.steps.at(-1)!;
      // The steps chain, so each one ends at the action the next one starts from.
      const ends = result.steps.map(({ node }) => {
        const { action, temporal } = nodes[node] as DirectiveNode;
        return temporal!.relation === "before"
          ? [action, temporal!.action]
          : [temporal!.action, action];
      });
      const reworded = ends.some(([, to], i) => to !== ends[(i + 1) % ends.length][0]);
      diagnostics.push({
        code: "logic.cycle",
        severity: "warning",
        source: nodes[first.node].source,
        related: nodes[last.node].source,
        cycle: cycles.length,
        message:
          "These steps cannot all run once in the specified order." +
          (reworded ? rewordedNote : ""),
      });
      cycles.push(result);
    }
  }
  // Listed texts that match no action in this run were probably edited since the review.
  const named = new Set(
    nodes.flatMap((n) => (n.kind === "directive" ? [n.action, n.temporal?.action] : [])),
  );
  const unmatchedActions =
    options.sameActions &&
    new Set(options.sameActions.flat().filter((text) => !named.has(text))).size;
  return {
    groups: base.groups,
    indices: obligations.map((r) => r.index),
    diagnostics,
    cycles,
    unmatchedActions,
  };
}

// Cross-check the selected guards and prove that no time assignment satisfies
// these strict inequalities. Choosing the steps and blockers stays in TypeScript.
export function cycleProof({ values, steps }: Cycle) {
  const guard = (g: Guard) => encodeGuard(guardGroups(g));
  if (!steps.length) throw new RangeError("Expected an order cycle.");
  const enabled = steps.map(
    ({ guard: g, blockers }) =>
      "(holds " + guard(g) + " && !([" + blockers.map(guard).join(",") + "].any holds))",
  );
  const bounds = steps.map(
    ({ from, to }, i) => "(h" + i + " : time " + nat(from) + " < time " + nat(to) + ")",
  );
  const chain = steps.reduce(
    (proof, _, i) => (i ? "(Nat.lt_trans " + proof + " h" + i + ")" : proof),
    "h0",
  );
  return `def bits : List Bool := [${values.map(bool).join(",")}]
def holds (guard : List (List (Nat × Bool))) : Bool :=
  guard.all fun group => group.any fun (i, b) => bits[i]? == some b

theorem enabled : [${enabled.join(",")}].all id = true := by decide
theorem impossible (time : Nat → Nat) ${bounds.join(" ")} : False :=
  Nat.lt_irrefl _ ${chain}
`;
}
