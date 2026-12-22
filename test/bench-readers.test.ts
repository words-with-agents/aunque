import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  agree,
  modelReader,
  readRecordings,
  recordAll,
  segments,
  type Ask,
} from "../bench/readers.ts";
import { compare, firstCases } from "../bench/run.ts";
import type { BenchCase } from "../bench/schema.ts";
import { scoreCases } from "../bench/score.ts";

const who = { reader: "fake", model: "fake-1" };
const text = "If urgent, publish the draft. The sky is blue.\nAlways run lint.";

const kase = (id: string, more: Partial<BenchCase> = {}): BenchCase => ({
  id,
  split: "dev",
  source: { origin: "authored" },
  text,
  gold: [
    {
      start: 0,
      end: 29,
      norm: "must",
      shape: "static",
      action: { text: "publish the draft", id: "publish" },
      conditions: [{ text: "urgent", id: "urgent", positive: true, exception: false }],
    },
    { start: 30, end: 46, abstain: "fact" },
    {
      start: 47,
      end: 63,
      norm: "must",
      shape: "static",
      action: { text: "run lint", id: "lint" },
      conditions: [],
      frequency: "always",
    },
  ],
  ...more,
});

const publish = {
  norm: "must",
  action: "publish the draft",
  conditions: [{ atom: "urgent", positive: true, exception: false }],
};
const lint = { norm: "must", action: "run lint", conditions: [], frequency: "always" };

/** A model that reads each target by its words. */
function fake(change: (stage: string, id: number) => object = () => ({})): Ask {
  return async ({ stage, passages }) => {
    const answers = (passages as { id: number; target: string }[]).map(({ id, target }) => {
      const reading = /publish/.test(target) ? publish : /lint/.test(target) ? lint : null;
      const other = change(stage, id);
      return {
        id,
        directive: reading !== null,
        reading: reading && { ...reading, ...other },
      };
    });
    return JSON.stringify(answers);
  };
}

async function recorded(ask: Ask, rounds: 1 | 2 = 1, cases = [kase("a")]) {
  const dir = mkdtempSync(join(tmpdir(), "aunque-readers-"));
  try {
    const file = join(dir, "readings.jsonl");
    const live = await recordAll(cases, file, ask, who, rounds);
    const stored = readRecordings(file);
    assert.deepEqual([...stored], [...live]);
    return { live, stored, raw: readFileSync(file, "utf8") };
  } finally {
    rmSync(dir, { recursive: true });
  }
}

test("segments cut one target per sentence, with its line", () => {
  assert.deepEqual(segments(text), [
    { line: 1, text: "If urgent, publish the draft." },
    { line: 1, text: "The sky is blue." },
    { line: 2, text: "Always run lint." },
  ]);
});

test("a recorded model reading scores against the annotations without a model", async () => {
  const { stored } = await recorded(fake());
  const report = scoreCases([kase("a")], modelReader(stored));
  assert.equal(report.detection.recall.value, 1);
  assert.equal(report.detection.precision.value, 1);
  assert.equal(report.structure.exact.value, 1);
  assert.equal(report.abstention.correct.value, 1);
});

test("a wrong reading is scored as one, not as an abstention", async () => {
  const { stored } = await recorded(fake((_, id) => (id === 0 ? { norm: "mustNot" } : {})));
  const report = scoreCases([kase("a")], modelReader(stored));
  assert.equal(report.detection.recall.value, 1);
  assert.equal(report.structure.norm.k, 1);
  assert.equal(report.structure.inversions.k, 1);
});

test("a reader that fails on a case abstains on all of it", async () => {
  const { stored } = await recorded(async () => undefined);
  assert.equal(stored.get("a")!.batches[0].propose, null);
  const report = scoreCases([kase("a")], modelReader(stored));
  assert.equal(report.detection.recall.value, 0);
  assert.equal(report.detection.precision.n, 0);
  assert.equal(report.abstention.unnecessary.byReason.unsupported, 2);
  assert.equal(report.abstention.correct.value, 1);
});

test("an invalid reply abstains like a failed call", async () => {
  const { stored } = await recorded(async () => "not json");
  const report = scoreCases([kase("a")], modelReader(stored));
  assert.equal(report.detection.recall.value, 0);
  assert.equal(report.abstention.unnecessary.byReason.unsupported, 2);
});

test("a failure in one case does not touch the others", async () => {
  const good = fake();
  let calls = 0;
  const ask: Ask = async (task) =>
    JSON.stringify(task.passages).includes("publish") && ++calls === 1 ? undefined : good(task);
  const { stored } = await recorded(ask, 1, [kase("a"), kase("b")]);
  const read = modelReader(stored);
  const [a, b] = ["a", "b"].map((id) => scoreCases([kase(id)], read));
  assert.equal(a.detection.recall.value, 0);
  assert.equal(b.detection.recall.value, 1);
});

test("two agreeing readings keep a directive, and disagreeing ones abstain", async () => {
  const ask = fake((stage, id) => (stage === "challenge" && id === 0 ? { norm: "may" } : {}));
  const { stored } = await recorded(ask, 2);
  const single = scoreCases([kase("a")], modelReader(stored));
  const agreed = scoreCases([kase("a")], modelReader(stored, "agreed"));
  assert.equal(single.detection.recall.value, 1);
  assert.equal(agreed.detection.recall.value, 0.5);
  assert.equal(agreed.abstention.unnecessary.byReason.ambiguous, 1);
  assert.equal(agreed.detection.precision.value, 1);
});

test("blind readings use review agreement for equivalent action spacing", async () => {
  const { stored } = await recorded(
    fake((stage, id) =>
      stage === "challenge" && id === 0 ? { action: "publish  the draft" } : {},
    ),
    2,
  );
  assert.equal(scoreCases([kase("a")], modelReader(stored, "agreed")).detection.recall.value, 1);
});

test("agreement needs a recorded second reading", async () => {
  const { stored } = await recorded(fake(), 1);
  assert.throws(() => scoreCases([kase("a")], modelReader(stored, "agreed")), RangeError);
  assert.equal(
    agree(
      { directive: false, reading: null },
      { directive: false, reading: null },
      "The sky is blue.",
    )?.directive,
    false,
  );
});

test("a recording of other text is refused", async () => {
  const { stored } = await recorded(fake());
  const edited = kase("a", { text: text + " Never push." });
  assert.throws(
    () =>
      modelReader(stored)({
        id: "a",
        kind: "prompt",
        text: edited.text,
        source: { path: "a.md", line: 1, column: 1 },
        holes: 0,
      }),
    /Record it again/,
  );
  assert.throws(() => scoreCases([kase("missing")], modelReader(stored)), /No recorded reading/);
});

test("a recording keeps raw replies and no case text", async () => {
  const { raw } = await recorded(fake());
  assert.ok(!raw.includes("sky"));
  assert.ok(raw.includes("publish the draft"));
});

test("a comparison lines up the readers", () => {
  const report = scoreCases([kase("a")]);
  const table = compare({ parser: report, model: report });
  assert.match(table, /^ +parser +model\n/);
  assert.match(table, /detection recall +\d/);
});

test("the first cases bring their whole group", () => {
  const group = { id: "g", cases: ["a", "c"], conflicts: [] };
  const cases = [kase("a", { groups: [group] }), kase("b"), kase("c")];
  assert.deepEqual(
    firstCases(cases, 1).map((c) => c.id),
    ["a", "c"],
  );
  assert.deepEqual(
    firstCases(cases, 2).map((c) => c.id),
    ["a", "b", "c"],
  );
});

test("the command never reads a model on the test split", () => {
  const run = (...args: string[]) =>
    spawnSync(process.execPath, ["bench/run.ts", ...args], { encoding: "utf8" });
  assert.match(
    run("--split", "test", "--reader", "claude", "--record", "x.jsonl").stderr,
    /dev split only/,
  );
  assert.match(run("--split", "test", "--replay", "x.jsonl").stderr, /dev split only/);
  assert.match(run("--reader", "claude").stderr, /with --record/);
});
