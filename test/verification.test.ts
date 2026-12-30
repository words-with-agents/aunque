import assert from "node:assert/strict";
import test from "node:test";
import { doctor, reviewPrompt, reviewGuides, type ReadingRuntimeOptions } from "../src/index.ts";
import { fixture } from "./fixtures/evaluate.ts";

const text = "Publish the report only if approved.\nIf urgent, publish the report.";
const expected = {
  action: "publish the report",
  norm: "mustNot",
  conditions: [{ atom: "approved", positive: false, exception: false }],
};
const request = {
  consent: true as const,
  models: {
    plan: "plan",
    classify: "classify",
    escalate: "escalate",
    propose: "third",
    challenge: "reviewer",
  },
  maxTokens: 20000,
  maxOutputTokens: 512,
  maxCalls: 4,
  countTokens: (s: string) => s.length,
  provide: async () => JSON.stringify(expected),
} satisfies ReadingRuntimeOptions & { consent: true };

test("a blind reading checks resolved rules and leaves a dissent visible after arbitration", async () => {
  const calls: string[] = [];
  const report = await reviewPrompt(fixture(text), {
    ...request,
    arbitrate: true,
    async provide(task, { model }) {
      calls.push(model);
      assert.deepEqual(Object.keys(task).sort(), [
        "context",
        "instructions",
        "responseSchema",
        "stage",
        "text",
      ]);
      assert.doesNotMatch(JSON.stringify(task), /sample\.md/);
      if (model === "third")
        return JSON.stringify({
          ...expected,
          norm: "must",
          conditions: [{ atom: "urgent", positive: true, exception: false }],
        });
      return JSON.stringify(expected);
    },
  });
assert.deepEqual(calls, ["reviewer", "reviewer", "third"]);
  assert.deepEqual(report.fidelity.results, [
    { index: 0, status: "agreed" },
    { index: 1, status: "disputed", arbitration: "agreed" },
  ]);
  assert.deepEqual(report.fidelity.differences, [
    { index: 1, stage: "challenge", changed: ["norm", "conditions"] },
  ]);
  assert.equal(report.coverage.directive, 2);
  assert.equal(report.logic.scenarios, 4);
  assert.equal(report.logic.lean, "notRun");
  assert.doesNotMatch(JSON.stringify(report), /sample|report|approved|urgent/);
});

test("abstentions, invalid replies and exhausted budgets never count as agreement", async () => {
  const entry = fixture(text + "\nSave the report.");
  const report = await reviewPrompt(entry, {
    ...request,
    maxCalls: 2,
    async provide(task) {
      return task.text === text.split("\n")[0] ? "null" : "private invalid reply";
    },
  });
  assert.deepEqual(
    report.fidelity.results.map((r) => r.status),
    ["abstained", "failed", "budget"],
  );
  assert.equal(report.fidelity.usage.calls, 2);
  // @ts-expect-error Check JS callers without consent.
  await assert.rejects(reviewPrompt(entry, { ...request, consent: false }), TypeError);
  await assert.rejects(
    reviewPrompt(entry, {
      ...request,
      arbitrate: true,
      models: { ...request.models, propose: "reviewer" },
    }),
    TypeError,
  );
});

test("Doctor keeps omitted groups and unavailable proofs visible", () => {
  const skipped = doctor(
    [
      {
        path: "test.md",
        text: Array.from({ length: 9 }, (_, i) => "Publish if flag" + i + ".").join(" "),
      },
    ],
    { lean: "missing-lean" },
  );
  assert.equal(skipped.logic.skipped, 1);
  assert.equal(skipped.logic.lean, "empty");
  assert.equal(
    doctor([{ path: "test.md", text }], { lean: "missing-lean" }).logic.lean,
    "unavailable",
  );
});

test(
  "a verified model can contain a conflict and a disputed reading",
  { skip: !process.env.LEAN },
  async () => {
    const report = await reviewPrompt(fixture(text), { ...request, lean: process.env.LEAN });
    assert.equal(report.logic.lean, "verified");
    assert.equal(report.logic.conflicts, 1);
    assert.equal(report.fidelity.results[1].status, "disputed");
    const cycle = doctor(
      [{ path: "guide.md", text: "Before publishing, review. Before reviewing, publish." }],
      { lean: process.env.LEAN },
    );
    assert.equal(cycle.logic.lean, "verified");
    assert.equal(cycle.logic.cycles, 1);
  },
);

test("the blind reader must preserve necessary and sufficient conditions, exceptions and alternatives", async () => {
  const entry = fixture("Publish only if approved and signed.\nDo not publish unless signed.");
  const report = await reviewPrompt(entry, {
    ...request,
    async provide(task) {
      return JSON.stringify({
        action: "publish",
        norm: "mustNot",
        conditions: String(task.text).startsWith("Publish")
          ? ["approved", "signed"].map((atom) => ({
              atom,
              positive: false,
              exception: false,
              anyOf: 0,
            }))
          : [{ atom: "signed", positive: true, exception: false }],
      });
    },
  });
  assert.deepEqual(
    report.fidelity.results.map((r) => r.status),
    ["agreed", "disputed"],
  );
  assert.equal(doctor([{ path: "test.md", text }]).fidelity.pending, 2);
});

test("malformed readings do not trigger arbitration", async () => {
  for (const reply of [
    { ...expected, norm: "maybe" },
    { ...expected, conditions: [{ ...expected.conditions[0], positive: "false" }] },
    { ...expected, conditions: [{ ...expected.conditions[0], anyOf: -1 }] },
    { ...expected, temporal: { relation: "before", action: "read" } },
    { ...expected, frequency: "sometimes" },
  ]) {
    const report = await reviewPrompt(fixture(text.split("\n")[0]), {
      ...request,
      arbitrate: true,
      provide: async () => JSON.stringify(reply),
    });
    assert.deepEqual(report.fidelity.results, [{ index: 0, status: "failed" }]);
    assert.equal(report.fidelity.usage.calls, 1);
  }
});

test("English review sees the whole restriction, requests JSON and rejects extra prose", async () => {
  const entry = fixture(
    "Check the affected\nfiles. Do not run full E2E\nunless asked. Before editing,\nread the guide.",
  );
  const output = JSON.stringify({
    action: "run full E2E",
    norm: "mustNot",
    conditions: [{ atom: "asked", positive: false, exception: true }],
  });
  const seen: string[] = [];
  const report = await reviewPrompt(entry, {
    ...request,
    async provide(task) {
      if (!String(task.text).includes("E2E")) return "null";
      seen.push(String(task.text));
      assert.match(String(task.context), /E2E\nunless asked\./);
      assert.doesNotMatch(task.instructions, /Spanish/);
      assert.ok(task.responseSchema);
      return "```json\n" + output + "\n```";
    },
  });
  assert.deepEqual(seen, ["Do not run full E2E\nunless asked."]);
  assert.equal(report.fidelity.results.filter((r) => r.status === "agreed").length, 1);
  const bad = await reviewPrompt(fixture("Publish."), {
    ...request,
    provide: async () => "Here:\n```json\n" + output + "\n```",
  });
  assert.equal(bad.fidelity.results[0].status, "failed");
});

test("across guides only cite provided lines from distinct sources and never return their contents", async () => {
  const files = [
    { path: "a.md", text: "Do not send.\nUpdate every release.", lines: [2] },
    { path: "b.md", text: "Do not update unrelated releases." },
  ];
  const answer = [{ kind: "scope", source: 1, related: 2 }];
  const result = await reviewGuides(files, {
    ...request,
    async provide(task) {
      assert.doesNotMatch(JSON.stringify(task), /Do not send|a\.md|b\.md/);
      return JSON.stringify(answer);
    },
  });
  assert.deepEqual(result.candidates, [
    { kind: "scope", source: { file: 1, line: 2 }, related: { file: 2, line: 1 } },
  ]);
  assert.doesNotMatch(JSON.stringify(result), /release/);
  for (const related of [1, 3, -1, 1.5]) {
    const bad = await reviewGuides(files, {
      ...request,
      provide: async () => JSON.stringify([{ ...answer[0], related }]),
    });
    assert.equal(bad.status, "failed");
  }
  assert.equal((await reviewGuides(files, { ...request, maxCalls: 0 })).status, "budget");
  await assert.rejects(reviewGuides([files[0], files[0]], request), TypeError);
});

test("a paraphrase of the same condition agrees and a flipped polarity does not", async () => {
  const sentence = text.split("\n")[0];
  const read = async (conditions: unknown) =>
    (
      await reviewPrompt(fixture(sentence), {
        ...request,
        provide: async () => JSON.stringify({ ...expected, conditions }),
      })
    ).fidelity;
  const unless = await read([{ atom: "approved", positive: false, exception: true }]);
  assert.deepEqual(unless.results, [{ index: 0, status: "agreed" }]);
  assert.deepEqual(unless.differences, []);
  const flipped = await read([{ atom: "approved", positive: true, exception: false }]);
  assert.deepEqual(flipped.results, [{ index: 0, status: "disputed" }]);
  assert.deepEqual(flipped.differences, [{ index: 0, stage: "challenge", changed: ["conditions"] }]);
});

test("readings overlap without changing what a budget, a cache or a failure decides", async () => {
  const entry = fixture(
    Array.from({ length: 20 }, (_, i) => `Deploy service${i % 15}.`).join("\n\n"),
  );
  async function review(options: Partial<ReadingRuntimeOptions>, down?: string, overrun = false) {
    const asked: string[] = [];
    let failed = false;
    let live = 0;
    let peak = 0;
    const { fidelity } = await reviewPrompt(entry, {
      ...request,
      maxCalls: 100,
      maxTokens: 1e6,
      ...options,
      arbitrate: true,
      async provide({ stage, text }) {
        const service = /service\d+/.exec(String(text))![0];
        if (failed && live) asked.push("overlap after failure");
        asked.push(`${stage} ${service}`);
        peak = Math.max(peak, ++live);
        await new Promise(setImmediate);
        live--;
        if (service === down) {
          failed = true;
          throw new Error("down");
        }
        if (overrun && stage === "propose" && service === "service2")
          return { text: "", usage: { input: 1, output: 513 } };
        // The first reader disputes every even service, so a review costs one or two calls.
        const norm = stage === "challenge" && /[02468]$/.test(service) ? "may" : "must";
        return JSON.stringify({ norm, action: "deploy " + service, conditions: [] });
      },
    });
    const statuses = fidelity.results.map((r) => r.status[0] + (r.arbitration?.[0] ?? ""));
    return { asked, peak, statuses: statuses.join(" "), usage: fidelity.usage, fidelity };
  }

  const all = await review({});
  assert.equal(all.peak, 10);
  assert.equal(all.asked.length, 31);
  assert.equal(all.statuses, "da a da a da a da a da a da a da a da da a da a da");
  assert.deepEqual(
    all.fidelity.differences.map((d) => d.index),
    all.fidelity.results.filter((r) => r.status === "disputed").map((r) => r.index),
  );

  const calls = await review({ maxCalls: 12 });
  assert.equal(calls.statuses, "da a da a da a da a" + " b".repeat(12));
  assert.equal(calls.usage.calls, 12);

  // Room for every real reply, but not for ten full output allowances at once.
  const tokens = await review({ maxTokens: all.usage.tokens + 5000, maxOutputTokens: 5000 });
  assert.equal(tokens.statuses, all.statuses);
  assert.deepEqual(tokens.usage, all.usage);

  const cache = { project: "p", permissions: "r", schema: "1", store: new Map<string, string>() };
  const cold = await review({ cache });
  assert.equal(cold.asked.length, new Set(cold.asked).size);
  assert.equal(cold.statuses, all.statuses);
  const filled = await review({ cache, maxCalls: 0 });
  assert.deepEqual([filled.asked, filled.statuses], [[], all.statuses]);

  // Overlap ends at the first provider error, so a dead provider is asked one at a time.
  const failed = await review({}, "service0");
  assert.equal(failed.peak, 1);
  assert.equal(failed.statuses, "f a da a da a da a da a da a da a da f a da a da");

  const late = await review({}, "service3");
  assert.ok(late.asked.includes("propose service4"));
  assert.ok(!late.asked.includes("overlap after failure"));

  const exceeded = await review({}, "service3", true);
  assert.equal(exceeded.fidelity.results[4].arbitration, "budget");
  assert.ok(!exceeded.asked.includes("propose service4"));
  assert.equal(exceeded.usage.calls, 8);

  const recovered = await review({
    countTokens(raw, model) {
      if (model === "third" && raw.includes("service0")) throw new Error("unknown");
      return raw.length;
    },
  });
  assert.ok(recovered.peak > 1);
});

test("review retains inherited token counters", async () => {
  class Counter {
    countTokens(raw: string) {
      return raw.length;
    }
  }
  const { countTokens: _, ...options } = request;
  const { fidelity } = await reviewPrompt(fixture(text), Object.assign(new Counter(), options));
  assert.equal(fidelity.usage.calls, 2);
});
