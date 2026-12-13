import { evaluate, type Policy, type Decision } from "./logic.ts";
export interface Annotation {
  id: string;
  kind: "fact" | "instruction";
  kept: boolean;
}
export interface Example {
  id: string;
  expected: readonly string[];
  observed: readonly string[];
}

/** One vote per independent case. Only a faithful candidate earns a density. */
export function score(tokens: number, units: readonly Annotation[], examples: readonly Example[]) {
  if (!Number.isSafeInteger(tokens) || tokens <= 0)
    throw new RangeError("Expected a positive token count.");
  for (const group of [units, examples]) {
    if (
      group.some((item) => !item.id) ||
      new Set(group.map((item) => item.id)).size !== group.length
    )
      throw new TypeError("Give every annotation and case a unique id.");
  }
  const lost = units.filter((u) => !u.kept).map((u) => u.id);
  const failed = examples
    .filter(({ expected, observed }) => {
      const a = new Set(expected),
        b = new Set(observed);
      return a.size !== b.size || [...a].some((value) => !b.has(value));
    })
    .map((e) => e.id);
  const count = (kind: Annotation["kind"]) => units.filter((u) => u.kind === kind && u.kept).length;
  const facts = count("fact"),
    instructions = count("instruction");
  const fidelity = examples.length
    ? (100 * (examples.length - failed.length)) / examples.length
    : null;
  const per100 =
    fidelity === 100 && units.length && !lost.length
      ? { facts: (facts * 100) / tokens, instructions: (instructions * 100) / tokens }
      : null;
  return { tokens, facts, instructions, fidelity, failed, lost, per100 };
}

/** Require the same question and domain. Compare outcomes even when rule ids change. */
export function comparePolicies(reference: Policy, candidate: Policy): Example[] {
  const expected = evaluate(reference);
  const observed = evaluate(candidate);
  if (reference.action !== candidate.action || expected.length !== observed.length)
    throw new TypeError("Compare the same action and scenario domain.");
  function outcomes(policy: Policy, decision: Decision) {
    return [
      decision.status,
      ...policy.rules.filter((r) => decision.effective.includes(r.id)).map((r) => r.norm),
    ];
  }
  return expected.map((answer, i) => {
    const actual = observed.find((d) => d.scenario === answer.scenario);
    if (
      !actual ||
      (answer.status !== "clear" && answer.status !== "outside") ||
      reference.scenarios[i].inScope !== candidate.scenarios[observed.indexOf(actual)].inScope
    )
      throw new TypeError("Resolve the reference and keep the same scenarios and scope.");
    return {
      id: answer.scenario,
      expected: outcomes(reference, answer),
      observed: outcomes(candidate, actual),
    };
  });
}

/** Compare sets of effective modalities and decision status in the declared domain. */
export function diffPolicies(reference: Policy, candidate: Policy) {
  const examples = comparePolicies(reference, candidate);
  const active = new Set(reference.scenarios.filter((s) => s.inScope).map((s) => s.id));
  if (!active.size) throw new TypeError("Expected at least one in-scope scenario.");
  const witnesses = examples.flatMap(({ id, expected, observed }) => {
    const before = new Set(expected),
      after = new Set(observed);
    const lost = [...before].filter((value) => !after.has(value));
    const added = [...after].filter((value) => !before.has(value));
    return lost.length || added.length ? [{ id, lost, added }] : [];
  });
  return {
    examples,
    witnesses,
    preserved: witnesses.every((w) => !w.lost.length),
    noAdditions: witnesses.every((w) => !w.added.length),
    matched: examples.length - witnesses.length,
    total: examples.length,
    inScope: {
      matched: active.size - witnesses.filter((w) => active.has(w.id)).length,
      total: active.size,
    },
  };
}
