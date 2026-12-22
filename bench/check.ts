import type { Report } from "./score.ts";

/** The counts the benchmark gate compares. A count is a plain integer, so the file reads well in a diff. */
export interface Baseline {
  answered: number;
  correct: number;
  inversions: number;
  droppedConditions: number;
  flippedExceptions: number;
  atomFalseMerges: number;
  actionFalseMerges: number;
  correctAbstentions: number;
  nonRules: number;
  coverageRead: number;
  coverageRules: number;
  conflictFalsePositives: number;
  conflictsFound: number;
}

export function baselineOf(report: Report): Baseline {
  return {
    answered: report.abstention.selectivePrecision.n,
    correct: report.abstention.selectivePrecision.k,
    inversions: report.structure.inversions.k,
    droppedConditions: report.structure.droppedConditions.k,
    flippedExceptions: report.structure.flippedExceptions.k,
    atomFalseMerges: report.identity.atoms.falseMerges.k,
    actionFalseMerges: report.identity.actions.falseMerges.k,
    correctAbstentions: report.abstention.correct.k,
    nonRules: report.abstention.correct.n,
    coverageRead: report.abstention.coverage.k,
    coverageRules: report.abstention.coverage.n,
    conflictFalsePositives: report.conflicts.fp,
    conflictsFound: report.conflicts.tp,
  };
}

const safety = [
  ["inversions", "must/mustNot inversions"],
  ["droppedConditions", "dropped conditions"],
  ["flippedExceptions", "flipped exceptions"],
  ["atomFalseMerges", "atom false merges"],
  ["actionFalseMerges", "action false merges"],
  ["conflictFalsePositives", "conflict false positives"],
] as const;

/** Compare fractions without division, so an empty denominator never gives NaN. */
const lower = (k: number, n: number, baseK: number, baseN: number) =>
  baseN > 0 && (n === 0 || k * baseN < baseK * n);

/** Regressions are what a pull request must not introduce; improvements are reasons to update the baseline. */
export function compareBaseline(baseline: Baseline, current: Baseline) {
  const regressions: string[] = [];
  const improvements: string[] = [];
  const note = (name: string, before: number, after: number, worse: boolean, better: boolean) => {
    if (worse) regressions.push(`${name}: ${before} -> ${after}`);
    else if (better) improvements.push(`${name}: ${before} -> ${after}`);
  };
  for (const [key, name] of safety)
    note(
      name,
      baseline[key],
      current[key],
      current[key] > baseline[key],
      current[key] < baseline[key],
    );
  note(
    "conflicts found",
    baseline.conflictsFound,
    current.conflictsFound,
    current.conflictsFound < baseline.conflictsFound,
    current.conflictsFound > baseline.conflictsFound,
  );
  const wrong = (b: Baseline) => b.answered - b.correct;
  note(
    "wrong answers",
    wrong(baseline),
    wrong(current),
    wrong(current) > wrong(baseline),
    wrong(current) < wrong(baseline),
  );
  const abstained = (b: Baseline) =>
    [b.correctAbstentions, b.nonRules, "correct abstentions on non-rules"] as const;
  const coverage = (b: Baseline) => [b.coverageRead, b.coverageRules, "coverage"] as const;
  for (const pick of [abstained, coverage]) {
    const [bk, bn, name] = pick(baseline);
    const [k, n] = pick(current);
    const text = `${name}: ${bk}/${bn} -> ${k}/${n}`;
    if (lower(k, n, bk, bn)) regressions.push(text);
    else if (lower(bk, bn, k, n)) improvements.push(text);
  }
  return { regressions, improvements };
}

export function summary(current: Baseline, result: ReturnType<typeof compareBaseline>) {
  const lines = [
    "| count | value |",
    "| --- | ---: |",
    ...Object.entries(current).map(([k, v]) => `| ${k} | ${v} |`),
    "",
  ];
  if (result.regressions.length)
    lines.push("Regressions:", ...result.regressions.map((r) => `- ${r}`));
  else if (result.improvements.length)
    lines.push(
      "Improvements (run `node bench/run.ts --write-baseline` to keep them):",
      ...result.improvements.map((r) => `- ${r}`),
    );
  else lines.push("No change from the baseline.");
  return lines.join("\n");
}
