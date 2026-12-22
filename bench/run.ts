import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import {
  callsNeeded,
  modelReader,
  readerNames,
  readRecordings,
  recordAll,
  subscriptionAsk,
  type Recording,
} from "./readers.ts";
import { baselineOf, compareBaseline, summary as baselineSummary, type Baseline } from "./check.ts";
import { loadCases, shapes, splits, type BenchCase, type Split } from "./schema.ts";
import { scoreCases, units, type Rate, type Report } from "./score.ts";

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
    ...Object.entries(conflicts.bySource).map(
      ([source, c]) => `  ${source}: tp ${c.tp}, fp ${c.fp}, fn ${c.fn}`,
    ),
    "shapes, not scored",
    ...(["all", "real", "authored"] as const).map((key) => {
      const total = shapes.reduce((sum, s) => sum + (report.shapes[key][s] ?? 0), 0);
      const parts = shapes.map((s) => {
        const n = report.shapes[key][s] ?? 0;
        return `${s} ${n} (${total ? ((100 * n) / total).toFixed(0) : 0}%)`;
      });
      return `  ${key.padEnd(9)}${String(total).padStart(4)}: ${parts.join(", ")}`;
    }),
  ].join("\n");
}

const summary: [string, (r: Report) => Rate][] = [
  ["detection precision", (r) => r.detection.precision],
  ["detection recall", (r) => r.detection.recall],
  ["exact, over detected rules", (r) => r.structure.exact],
  ["selective precision", (r) => r.abstention.selectivePrecision],
  ["correct on non-rules", (r) => r.abstention.correct],
  ["unnecessary abstentions", (r) => r.abstention.unnecessary],
  ["conflict precision", (r) => r.conflicts.precision],
  ["conflict recall", (r) => r.conflicts.recall],
];

/** The headline rates of each reader side by side, on the same cases. */
export function compare(reports: Record<string, Report>) {
  const names = Object.keys(reports);
  const width = 11;
  return [
    "".padEnd(30) + names.map((n) => n.padStart(width)).join(""),
    ...summary.map(
      ([label, pick]) =>
        label.padEnd(30) +
        names.map((n) => percent(pick(reports[n]).value).padStart(width)).join(""),
    ),
  ].join("\n");
}

/** The first `limit` cases, with every case that shares a group with one of them. */
export function firstCases(cases: readonly BenchCase[], limit: number) {
  const chosen = new Set(cases.slice(0, limit).map((c) => c.id));
  for (const c of cases)
    for (const g of c.groups ?? [])
      if (g.cases.some((id) => chosen.has(id))) g.cases.forEach((id) => chosen.add(id));
  return cases.filter((c) => chosen.has(c.id));
}

if (import.meta.main) {
  const { values } = parseArgs({
    options: {
      split: { type: "string", default: "dev" },
      data: { type: "string", default: fileURLToPath(new URL("./data", import.meta.url)) },
      json: { type: "string" },
      check: { type: "string" },
      "write-baseline": { type: "boolean", default: false },
      reader: { type: "string" },
      record: { type: "string" },
      replay: { type: "string" },
      rounds: { type: "string", default: "1" },
      limit: { type: "string" },
    },
  });
  if (!splits.includes(values.split as Split))
    throw new RangeError("Expected --split dev or test.");
  const model = values.reader !== undefined || values.replay !== undefined;
  const baseline = values.check !== undefined || values["write-baseline"];
  if (baseline && (values.split !== "dev" || model || values.limit !== undefined))
    throw new RangeError("The baseline requires the full dev split with the parser.");
  if (model && values.split !== "dev")
    throw new RangeError("Model readings use the dev split only.");
  if ((values.reader === undefined) !== (values.record === undefined))
    throw new TypeError("Pass --reader with --record, to keep what the model read.");
  if (values.reader !== undefined && values.replay !== undefined)
    throw new TypeError("Pass --reader or --replay, not both.");
  const rounds = values.rounds === "2" ? 2 : values.rounds === "1" ? 1 : undefined;
  if (!rounds) throw new RangeError("Expected --rounds 1 or 2.");

  if (values.split === "test")
    console.error("warning: the test split is locked, so score it only for a release check.");
  let cases = loadCases(values.data, values.split as Split);
  if (values.limit) {
    const limit = Number(values.limit);
    if (!Number.isInteger(limit) || limit < 1) throw new RangeError("Expected a positive --limit.");
    cases = firstCases(cases, limit);
  }

  let recordings: Map<string, Recording> | undefined;
  if (values.reader !== undefined) {
    if (!readerNames.some((n) => n === values.reader))
      throw new RangeError(`Expected --reader ${readerNames.join(" or ")}.`);
    const reader = values.reader as (typeof readerNames)[number];
    const { ask, model } = subscriptionAsk(reader, callsNeeded(units(cases), rounds));
    recordings = await recordAll(cases, values.record!, ask, { reader, model }, rounds);
  } else if (values.replay !== undefined) {
    recordings = readRecordings(values.replay);
    const covered = new Set([...recordings.values()].flatMap((r) => r.cases));
    cases = cases.filter((c) => covered.has(c.id));
  }

  const reports: Record<string, Report> = { parser: scoreCases(cases) };
  if (recordings) {
    reports.model = scoreCases(cases, modelReader(recordings));
    if ([...recordings.values()].every((r) => r.batches.every((b) => b.challenge !== undefined)))
      reports.agreed = scoreCases(cases, modelReader(recordings, "agreed"));
  }
  if (recordings) {
    console.log(compare(reports));
    for (const [name, report] of Object.entries(reports))
      console.log(`\n== ${name} ==\n${format(report)}`);
  } else console.log(format(reports.parser));
  if (values.json)
    writeFileSync(
      values.json,
      JSON.stringify(recordings ? reports : reports.parser, null, 2) + "\n",
    );
  if (baseline) {
    const current = baselineOf(reports.parser);
    const file = values.check ?? fileURLToPath(new URL("./baseline.json", import.meta.url));
    if (values["write-baseline"]) {
      writeFileSync(file, JSON.stringify(current, null, 2) + "\n");
    }
    if (values.check !== undefined) {
      const result = compareBaseline(JSON.parse(readFileSync(file, "utf8")) as Baseline, current);
      const text = baselineSummary(current, result);
      console.log("\n" + text);
      if (process.env.GITHUB_STEP_SUMMARY)
        appendFileSync(
          process.env.GITHUB_STEP_SUMMARY,
          "### Reading benchmark, dev split\n\n" + text + "\n",
        );
      if (result.regressions.length) process.exitCode = 1;
    }
  }
}
