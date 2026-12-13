import type { DirectiveProposal } from "./assist.ts";

type ReadingRule = Pick<DirectiveProposal, "action" | "norm" | "conditions">;

export interface ReadingReference {
  index: number;
  /** Use null for a node that should produce no proposal, including local resolutions. */
  expected: ReadingRule | null;
}

export interface ReadingRun {
  nodes: readonly {
    index: number;
    status: string;
    labels: readonly string[];
    proposal?: ReadingRule;
  }[];
  usage: { calls: number; tokens: number };
}

function guards(rule: ReadingRule) {
  return JSON.stringify(
    rule.conditions
      .map(({ atom, positive, exception }) => JSON.stringify([atom, positive, exception]))
      .sort(),
  );
}

/**
 * Compare proposals by node. Each run must cover the same annotated entry.
 * Coverage measures exact recovery of expected rules. Only a complete run
 * with no changes or false positives earns a cost per faithful rule.
 */
export function evaluateReadings(
  reference: readonly ReadingReference[],
  runs: readonly ReadingRun[],
) {
  const key = new Map<number, ReadingRule | null>();
  let expected = 0;
  for (const { index, expected: rule } of reference) {
    if (!Number.isSafeInteger(index) || index < 0 || key.has(index) || rule === undefined)
      throw new TypeError("Annotate each node index exactly once.");
    key.set(index, rule);
    if (rule) expected++;
  }

  return runs.map(({ nodes, usage: { calls, tokens } }) => {
    if (![calls, tokens].every((n) => Number.isSafeInteger(n) && n >= 0))
      throw new RangeError("Expected nonnegative call and token counts.");
    const remaining = new Map(key);
    const counts = {
      expected,
      faithful: 0,
      omissions: 0,
      falsePositives: 0,
      inversions: 0,
      changedNorms: 0,
      changedActions: 0,
      changedConditions: 0,
      abstentions: 0,
      incomplete: 0,
    };
    for (const { index, status, proposal } of nodes) {
      const rule = remaining.get(index);
      if (rule === undefined) throw new TypeError("Use each annotated index once.");
      remaining.delete(index);
      if (status === "abstained") counts.abstentions++;
      if (!["excluded", "resolved", "classified", "ineligible", "proposed"].includes(status))
        counts.incomplete++;
      if ((status === "proposed") !== !!proposal)
        throw new TypeError("Only proposed nodes must carry a proposal.");
      if (!rule) {
        if (proposal) counts.falsePositives++;
      } else if (!proposal) {
        counts.omissions++;
      } else {
        const action = rule.action === proposal.action;
        const norm = rule.norm === proposal.norm;
        const conditions = guards(rule) === guards(proposal);
        if (!action) counts.changedActions++;
        if (!conditions) counts.changedConditions++;
        if (!norm) {
          counts.changedNorms++;
          const pair = [rule.norm, proposal.norm];
          if (action && pair.includes("mustNot") && !pair.includes("needNot")) counts.inversions++;
        }
        if (action && norm && conditions) counts.faithful++;
      }
    }
    if (remaining.size) throw new TypeError("Provide a result for every annotated node.");
    return {
      ...counts,
      tokens,
      calls,
      coverage: expected ? counts.faithful / expected : null,
      tokensPerFaithful:
        expected && counts.faithful === expected && !counts.falsePositives && !counts.incomplete
          ? tokens / expected
          : null,
    };
  });
}
