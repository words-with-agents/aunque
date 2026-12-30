import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeInterpretations,
  compilePassages,
  interpretationStatus,
  proposeHypotheses,
  readInstructionTables,
} from "../src/index.ts";

function pairs(text: string) {
  const entry = {
    id: "private-doc",
    source: { path: "private-guide.md", line: 1, column: 1 },
    kind: "instructions",
    holes: 0,
    text,
  };
  return analyzeInterpretations(compilePassages(entry), readInstructionTables(entry));
}

const phase = `Advance to the next phase only when approved.

| Request | Starts at | Usual order |
| --- | --- | --- |
| New draft | 1 | Edit, then 2 and 3 |`;

test("the same blocked transition changes status only under the proposed reading", async () => {
  const input = pairs(phase);
  assert.equal(input.length, 1);
  for (const sequence of ["binding", "usual"]) {
    const { calls, items } = await proposeHypotheses(input, {
      consent: true,
      maxCalls: 1,
      async provide(task) {
        assert.equal(task.kind, "phase");
        assert.deepEqual(task.sequences, ["binding", "usual"]);
        assert.doesNotMatch(JSON.stringify(task), /private|approved|New draft/);
        return JSON.stringify({ evidence: task.evidence, sequence, satisfied: false });
      },
    });
    assert.equal(calls, 1);
    const [item] = items;
    assert.equal(item.state, "proposed");
    assert.equal(item.status, sequence === "binding" ? "conditional_conflict" : "compatible");
    assert.equal(interpretationStatus(input[0]), "undetermined");
  }
});

const limit = "Load Ada at most once per pass.";
const frequency = limit + "\nAda runs before editing and again on the final draft.";

test("a provider can stress a second use without seeing the actor or receiving the answer", async () => {
  const input = pairs(frequency);
  assert.equal(input.length, 1);
  const { items } = await proposeHypotheses([...input, ...input], {
    consent: true,
    maxCalls: 2,
    async provide({ instructions, ...data }) {
      const body = JSON.stringify(data);
      assert.match(instructions, /pass boundary is unknown/);
      assert.doesNotMatch(
        instructions + body,
        /private|Ada|editing|draft|witness|conditional_conflict/,
      );
      const { evidence, sequences } = JSON.parse(body);
      assert.deepEqual(sequences, ["binding"]);
      return JSON.stringify({
        evidence,
        sequence: sequences[0],
        load: evidence[0] === "guard-0" ? "fresh" : "reuse",
        pass: "same",
      });
    },
  });
  assert.deepEqual(
    items.map((item) => item.state === "proposed" && item.status),
    ["conditional_conflict", "compatible"],
  );
});

test("no calls for settled cases, unmodeled pairs or work over budget", async () => {
  const [unresolved] = pairs(phase);
  const input = [
    ...pairs(limit + "\nLoad Ada twice in pass A."),
    ...pairs(limit + "\nLoad Ada once in pass A."),
    { ...unresolved, readings: [] },
    unresolved,
    unresolved,
    unresolved,
  ];
  let sent = 0;
  const report = await proposeHypotheses(input, {
    consent: true,
    maxCalls: 2,
    async provide() {
      if (++sent === 1) throw new Error("private provider error");
      return "null";
    },
  });
  assert.equal(sent, 2);
  assert.equal(report.calls, sent);
  assert.deepEqual(
    report.items.map((i) => i.state),
    ["settled", "settled", "unmodeled", "failed", "abstained", "budget"],
  );
  assert.doesNotMatch(JSON.stringify(report), /private/);
});

test("requires explicit consent and a finite nonnegative integer budget before calling", async () => {
  let sent = 0;
  const provide = async () => {
    sent++;
    return "null";
  };
  const input = pairs(phase);
  // @ts-expect-error Runtime callers can omit consent.
  await assert.rejects(proposeHypotheses(input, { maxCalls: 1, provide }), TypeError);
  for (const maxCalls of [Infinity, NaN, -1, 0.1])
    await assert.rejects(
      proposeHypotheses(input, { consent: true, maxCalls, provide }),
      RangeError,
    );
  const { items } = await proposeHypotheses(input, { consent: true, maxCalls: 0, provide });
  assert.equal(items[0].state, "budget");
  assert.equal(sent, 0);
});

test("rejects invented authority, mismatched evidence, malformed JSON and unsupported assumptions", async () => {
  const [input] = pairs(frequency);
  const valid = {
    evidence: ["guard-0", "sequence-0"],
    sequence: "binding",
    load: "fresh",
    pass: "same",
  };
  const raw = JSON.stringify(valid);
  for (const response of [
    "{private",
    raw + " ".repeat(4096),
    raw.replace("{", '{"p\\u0061ss":"different",'),
    ...[
      { evidence: undefined },
      { evidence: [] },
      { evidence: ["sequence-0", "guard-0"] },
      { evidence: ["guard-1", "sequence-1"] },
      { sequence: "usual" },
      { rank: 1 },
      { rule: "must" },
      { status: "conflict" },
      { satisfied: true },
      { load: "unknown" },
      { pass: "unknown" },
      { pass: null },
    ].map((change) => JSON.stringify({ ...valid, ...change })),
  ]) {
    const report = await proposeHypotheses([input], {
      consent: true,
      maxCalls: 1,
      provide: async () => response,
    });
    assert.deepEqual(report, { calls: 1, items: [{ index: 0, state: "invalid" }] });
  }
});

test("the callback cannot change the local policy, available readings or evidence IDs", async () => {
  const input = [...pairs(phase), ...pairs(frequency), ...pairs(phase)];
  const { items } = await proposeHypotheses(input, {
    consent: true,
    maxCalls: 3,
    async provide(task) {
      if (task.evidence[0] === "guard-0") {
        input.forEach((pair) => {
          pair.readings.length = 0;
        });
        task.evidence[1] = "fabricated";
      }
      if (task.kind === "frequency") {
        task.sequences.push("usual");
        return JSON.stringify({
          evidence: task.evidence,
          sequence: "usual",
          load: "reuse",
          pass: "same",
        });
      }
      return JSON.stringify({ evidence: task.evidence, sequence: "binding", satisfied: false });
    },
  });
  assert.deepEqual(
    items.map((i) => i.state),
    ["invalid", "invalid", "proposed"],
  );
  assert.equal(items[2].state === "proposed" && items[2].status, "conditional_conflict");
});

test("proposals overlap, keep their order and stop at the call budget", async () => {
  const input = Array.from({ length: 14 }, () => pairs(phase)[0]);
  let live = 0;
  let peak = 0;
  const { calls, items } = await proposeHypotheses(input, {
    consent: true,
    maxCalls: 12,
    async provide({ evidence }) {
      peak = Math.max(peak, ++live);
      await new Promise(setImmediate);
      live--;
      return JSON.stringify({ evidence, sequence: "binding", satisfied: false });
    },
  });
  assert.equal(calls, 12);
  assert.ok(peak > 1 && peak <= 10);
  assert.deepEqual(
    items.map((item) => [item.index, item.state]),
    input.map((_, i) => [i, i < 12 ? "proposed" : "budget"]),
  );
});

test("an immediate rejection serializes proposals already admitted", async () => {
  let calls = 0;
  let live = 0;
  let overlapAfterError = false;
  await proposeHypotheses(Array.from({ length: 8 }, () => pairs(phase)[0]), {
    consent: true,
    maxCalls: 8,
    async provide() {
      if (++calls === 4) throw new Error("down");
      if (calls > 4 && live) overlapAfterError = true;
      live++;
      await new Promise(setImmediate);
      live--;
      return "null";
    },
  });
  assert.equal(calls, 8);
  assert.equal(overlapAfterError, false);
});
