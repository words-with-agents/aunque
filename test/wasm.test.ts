import test from "node:test";
import assert from "node:assert/strict";
import { compilePrompt } from "../src/compiler.ts";
import { conflictProof } from "../src/conflicts.ts";
import { analyzeProgram } from "../src/policy.ts";
import { checkLeanWasm, type LeanWorker } from "../src/wasm.ts";

const { cycles, groups } = analyzeProgram(
  compilePrompt({
    id: "private",
    kind: "prompt",
    text: "Before publishing, review. Before reviewing, publish. Save. Never save.",
    holes: 0,
    source: { path: "private.md", line: 1, column: 1 },
  }).nodes,
);
const info = (message: string) => ({ severity: "information", message });
const clear = (name: string) => info("'" + name + "' does not depend on any axioms");
const pass = {
  id: 1,
  ok: true,
  exitCode: 0,
  messages: [clear("extended"), clear("covers"), clear("exhaustive"), clear("case_0")],
};
const conflictFailure = {
  severity: "error",
  line:
    conflictProof(groups[0])
      .split("\n")
      .findIndex((line) => line.startsWith("theorem case_0 ")) + 1,
  message: "Tactic `decide` proved that the proposition is false",
};

function runner(reply: unknown) {
  let stopped = 0;
  let source = "";
  const worker: LeanWorker = {
    onmessage: null,
    onerror: null,
    onmessageerror: null,
    postMessage(data) {
      source = data.source;
      if (reply === "throw") throw new Error("private");
      if (reply === "transport") return this.onmessageerror?.(new MessageEvent("messageerror"));
      if (reply !== "timeout") this.onmessage?.(new MessageEvent("message", { data: reply }));
    },
    terminate() {
      stopped++;
    },
  };
  return {
    worker: () => worker,
    inspect() {
      assert.equal(stopped, 1);
      assert.doesNotMatch(source, /private|publish|save|review\./);
      return source;
    },
  };
}

test("sends a generated proof and checks every theorem in an isolated worker", async () => {
  const cycle = runner({
    ...pass,
    messages: [
      info("'_private.0.enabled' depends on axioms: [propext]"),
      clear("_private.0.impossible"),
    ],
  });
  assert.equal(await checkLeanWasm(cycles[0], cycle.worker), "verified");
  assert.match(cycle.inspect(), /#print axioms enabled\n#print axioms impossible/);
  const conflict = runner(pass);
  assert.equal(await checkLeanWasm(groups[0], conflict.worker), "verified");
  assert.match(conflict.inspect(), /#print axioms case_0/);
});

test("distinguishes Lean errors from worker failures and incomplete proofs", async () => {
  const rejected = runner({
    id: 1,
    ok: false,
    exitCode: 1,
    messages: [{ severity: "error", line: 7, message: "Application type mismatch" }],
  });
  assert.equal(await checkLeanWasm(cycles[0], rejected.worker), "rejected");
  rejected.inspect();
  for (const reply of [
    null,
    {},
    "throw",
    "timeout",
    "transport",
    ...[null, 0, "false"].map((ok) => ({
      id: 1,
      ok,
      exitCode: 1,
      messages: [{ severity: "error", line: 7, message: "Application type mismatch" }],
    })),
    {
      id: 1,
      ok: false,
      exitCode: 1,
      messages: [{ severity: "error", line: 7, message: "IO error" }],
    },
    { ...pass, id: 2 },
    { ...pass, fatal: "private" },
    { ...pass, messages: [] },
    { ...pass, messages: [clear("case_0")] },
    { ...pass, messages: [clear("other")] },
    { ...pass, messages: [clear("case_0"), info("sorryAx")] },
    { ...pass, messages: [info("'case_0' depends on axioms: [sorryAx]")] },
    { ...pass, messages: [info("'case_0' depends on axioms: [anotherAxiom]")] },
    { ...pass, messages: [clear("case_0"), { severity: "error", message: "private" }] },
    { id: 1, ok: false, exitCode: 1, messages: [] },
  ]) {
    const run = runner(reply);
    await assert.rejects(checkLeanWasm(groups[0], run.worker, 10), {
      message: "Lean verification unavailable.",
    });
    run.inspect();
  }
});

test("accepts Lean recovery reports only for the theorem whose proof failed", async () => {
  const recovery = info("'case_0' depends on axioms: [sorryAx]");
  const failed = { id: 1, ok: false, exitCode: 1 };
  for (const messages of [
    [conflictFailure, recovery],
    [recovery, conflictFailure],
  ]) {
    const run = runner({ ...failed, messages });
    assert.equal(await checkLeanWasm(groups[0], run.worker), "rejected");
    run.inspect();
  }
  for (const messages of [
    [recovery],
    [conflictFailure, recovery, recovery],
    [conflictFailure, info("'unknown' depends on axioms: [sorryAx]")],
    [conflictFailure, info("'case_0' depends on axioms: [sorryAx, unknown]")],
    [{ ...conflictFailure, line: conflictFailure.line - 1 }, recovery],
  ]) {
    const run = runner({ ...failed, messages });
    await assert.rejects(checkLeanWasm(groups[0], run.worker), {
      message: "Lean verification unavailable.",
    });
    run.inspect();
  }
  const cycleFailure = { severity: "error", line: 7, message: "Application type mismatch" };
  const impossibleRecovery = info("'impossible' depends on axioms: [sorryAx]");
  const cycle = runner({
    ...failed,
    messages: [clear("enabled"), impossibleRecovery, cycleFailure],
  });
  assert.equal(await checkLeanWasm(cycles[0], cycle.worker), "rejected");
  cycle.inspect();
  const wrongClaim = runner({
    ...failed,
    messages: [impossibleRecovery, { ...cycleFailure, line: 5 }],
  });
  await assert.rejects(checkLeanWasm(cycles[0], wrongClaim.worker), {
    message: "Lean verification unavailable.",
  });
  wrongClaim.inspect();
});

test("rejects unrecognized diagnostics regardless of their position in a failed reply", async () => {
  const warning = { severity: "warning", line: 1, message: "unknown diagnostic" };
  const recovery = info("'case_0' depends on axioms: [sorryAx]");
  for (const messages of [
    [conflictFailure, recovery, warning],
    [warning, recovery, conflictFailure],
  ]) {
    const run = runner({ id: 1, ok: false, exitCode: 1, messages });
    await assert.rejects(checkLeanWasm(groups[0], run.worker), {
      message: "Lean verification unavailable.",
    });
    run.inspect();
  }
});

test("requires a witness and a bounded timeout before opening a worker", async () => {
  const start = () => {
    throw new Error("worker started");
  };
  await assert.rejects(checkLeanWasm({ ...cycles[0], steps: [] }, start), RangeError);
  await assert.rejects(checkLeanWasm(groups[0], start, -10), RangeError);
  const empty = { ...groups[0], policy: { ...groups[0].policy, scenarios: [] } };
  await assert.rejects(checkLeanWasm(empty, start), TypeError);
});
