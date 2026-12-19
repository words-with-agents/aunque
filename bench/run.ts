import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { loadCases, splits, type Split } from "./schema.ts";
import { baselineOf, compareBaseline, summary, type Baseline } from "./check.ts";
import { scoreCases, type Rate, type Report } from "./score.ts";

const percent = (v: number | null) => (v === null ? "n/a" : (v * 100).toFixed(1) + "%");

function row(name: string, r: Rate) {
  const interval = r.lo === null ? "" : `  [${percent(r.lo)}, ${percent(r.hi)}]`;
  return `${name.padEnd(34)}${percent(r.value).padStart(8)}  ${`${r.k}/${r.n}`.padStart(9)}${interval}`;
}

export function format(report: Report) {
  const { detection, structure, identity, abstention, conflicts } = report;
  const merge = (name: string, i: Report["identity"]["atoms"]) => [
    row(`${name} pair precision`, i.precision),
    row(`${name} pair recall`, i.recall),
    `${`${name} pair F1`.padEnd(34)}${percent(i.f1).padStart(8)}`,
    row(`${name} false merges`, i.falseMerges),
    row(`${name} missed merges`, i.missedMerges),
  ];
  return [
    `${report.cases} cases, ${report.gold.rules} rules, ${report.gold.abstentions} abstentions`,
    "",
    "detection",
    row("  precision", detection.precision),
    row("  recall", detection.recall),
    "structure, over detected rules",
    ...(["norm", "action", "order", "frequency", "guard", "exact"] as const).map((k) =>
      row("  " + k, structure[k]),
    ),
    row("  must/mustNot inversions", structure.inversions),
    row("  dropped conditions", structure.droppedConditions),
    row("  flipped exceptions", structure.flippedExceptions),
    "identity",
    ...merge("  atom", identity.atoms),
    ...merge("  action", identity.actions),
    "abstention",
    row("  coverage", abstention.coverage),
    row("  selective precision", abstention.selectivePrecision),
    row("  correct on non-rules", abstention.correct),
    ...Object.entries(abstention.correctByReason).map(([reason, r]) => row("    " + reason, r)),
    row("  unnecessary abstentions", abstention.unnecessary),
    ...Object.entries(abstention.unnecessary.byReason).map(
      ([reason, n]) => `${("    " + reason).padEnd(34)}${String(n).padStart(8)}`,
    ),
    "conflicts",
    row("  precision", conflicts.precision),
    row("  recall", conflicts.recall),
    `  tp ${conflicts.tp}, fp ${conflicts.fp}, fn ${conflicts.fn}`,
  ].join("\n");
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      split: { type: "string", default: "dev" },
      data: { type: "string", default: new URL("./data", import.meta.url).pathname },
      json: { type: "string" },
      check: { type: "string" },
      "write-baseline": { type: "boolean", default: false },
    },
  });
  if (!splits.includes(values.split as Split))
    throw new RangeError("Expected --split dev or test.");
  const report = scoreCases(loadCases(values.data, values.split as Split));
  console.log(format(report));
  if (values.json) writeFileSync(values.json, JSON.stringify(report, null, 2) + "\n");
  const current = baselineOf(report);
  const file = values.check ?? new URL("./baseline.json", import.meta.url).pathname;
  if (values["write-baseline"]) {
    if (values.split !== "dev") throw new RangeError("The baseline is the dev split.");
    writeFileSync(file, JSON.stringify(current, null, 2) + "\n");
  }
  if (values.check) {
    const result = compareBaseline(JSON.parse(readFileSync(file, "utf8")) as Baseline, current);
    const text = summary(current, result);
    console.log("\n" + text);
    if (process.env.GITHUB_STEP_SUMMARY)
      appendFileSync(
        process.env.GITHUB_STEP_SUMMARY,
        "### Reading benchmark, dev split\n\n" + text + "\n",
      );
    if (result.regressions.length) process.exitCode = 1;
  }
}
