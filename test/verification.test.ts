import assert from "node:assert/strict";
import test from "node:test";
import { doctor, reviewPrompt, type ReadingRuntimeOptions } from "../src/index.ts";
import { fixture } from "./fixtures/evaluate.ts";

const text = "Publica el informe únicamente si está aprobado.\nSi es urgente, publica el informe.";
const expected = {
  action: "publicar el informe",
  norm: "mustNot",
  conditions: [{ atom: "está aprobado", positive: false, exception: false }],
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
      assert.deepEqual(Object.keys(task).sort(), ["context", "instructions", "stage", "text"]);
      assert.doesNotMatch(JSON.stringify(task), /sample.md|publicar el informe/);
      if (model === "third")
        return JSON.stringify({
          ...expected,
          norm: "must",
          conditions: [{ atom: "es urgente", positive: true, exception: false }],
        });
      return JSON.stringify(expected);
    },
  });
  assert.deepEqual(calls, ["reviewer", "reviewer", "third"]);
  assert.deepEqual(report.fidelity.results, [
    { index: 0, status: "agreed" },
    { index: 1, status: "disputed", arbitration: "agreed" },
  ]);
  assert.equal(report.coverage.directive, 2);
  assert.equal(report.logic.scenarios, 4);
  assert.equal(report.logic.lean, "notRun");
  assert.doesNotMatch(JSON.stringify(report), /sample|informe|aprobado|urgente/);
});

test("abstentions, invalid replies and exhausted budgets never count as agreement", async () => {
  const entry = fixture(text + "\nGuarda el informe.");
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
          : [{ atom: "signed", positive: false, exception: false }],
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
