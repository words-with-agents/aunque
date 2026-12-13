import type { Location } from "./catalog.ts";

export const norms = Object.freeze(["must", "mustNot", "may", "needNot"] as const);
export type Norm = (typeof norms)[number];

export interface Scenario {
  id: string;
  inScope: boolean;
}
export interface Rule {
  id: string;
  source?: Location;
  cases: readonly string[];
  norm: Norm;
  rank: number;
}
/** Each policy describes one action. Scenarios are the entire declared domain. */
export interface Policy {
  action: string;
  scenarios: readonly Scenario[];
  rules: readonly Rule[];
}
export interface Decision {
  scenario: string;
  status: "clear" | "gap" | "conflict" | "outside" | "leak";
  effective: string[];
  suppressed: string[];
  conflicts: [string, string][];
}

function clash(a: Norm, b: Norm) {
  if (a === "must") return b === "mustNot" || b === "needNot";
  if (a === "mustNot") return b === "must" || b === "may";
  return a === "may" ? b === "mustNot" : b === "must";
}

export function evaluate({ action, scenarios, rules }: Policy): Decision[] {
  const domain = new Set(scenarios.map((s) => s.id));
  if (
    !action ||
    !domain.size ||
    domain.size !== scenarios.length ||
    domain.has("") ||
    scenarios.some((s) => typeof s.inScope !== "boolean")
  )
    throw new TypeError("Expected an action and distinct scenarios with explicit scope.");
  const ids = new Set<string>();
  for (const rule of rules) {
    if (
      !rule.id ||
      ids.has(rule.id) ||
      !norms.includes(rule.norm) ||
      !Number.isSafeInteger(rule.rank) ||
      rule.rank < 0 ||
      rule.cases.some((id) => !domain.has(id))
    )
      throw new TypeError("Invalid rule, rank, duplicate id or unknown scenario.");
    ids.add(rule.id);
  }
  return scenarios.map(({ id, inScope }) => {
    const active = rules.filter((r) => r.cases.includes(id));
    const effective = active.filter(
      (r) => !active.some((other) => other.rank > r.rank && clash(r.norm, other.norm)),
    );
    const conflicts: [string, string][] = [];
    for (const [i, a] of effective.entries()) {
      for (const b of effective.slice(i + 1))
        if (clash(a.norm, b.norm)) conflicts.push([a.id, b.id]);
    }
    const status = !inScope
      ? active.length
        ? "leak"
        : "outside"
      : conflicts.length
        ? "conflict"
        : effective.length
          ? "clear"
          : "gap";
    return {
      scenario: id,
      status,
      effective: effective.map((r) => r.id),
      suppressed: active.filter((r) => !effective.includes(r)).map((r) => r.id),
      conflicts,
    };
  });
}
