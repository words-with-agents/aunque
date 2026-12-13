import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approveDirective,
  coordinatePrerequisite,
  coordinateScope,
  type ScopeRequest,
  type RuntimeTask,
} from "../src/index.ts";

const action = "Escalate the ticket";
const atom = "the editor accepts the final response";
const sentence = action + " only when " + atom + ".";
const local = { atom, positive: false, exception: false };
const archived = { atom: "archived tickets", positive: true, exception: false };
const options = { scope: "editor", rank: 2 };

async function review(prefix: string, text = sentence, suffix = "", role = "restriction") {
  const entry = {
    id: "private-id",
    kind: "prompt",
    holes: 0,
    source: { path: "private.md", line: 4, column: 1 },
    text: prefix + text + suffix,
  };
  const runtime: ScopeRequest = {
    start: prefix.length,
    context: true,
    consent: true,
    models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
    maxCalls: 4,
    maxTokens: 20000,
    maxOutputTokens: 512,
    countTokens: (t) => t.length,
    provide: async ({ text }) => JSON.stringify({ role, evidence: text }),
  };
  const { reading: scopeReading } = await coordinateScope(entry, runtime, options);
  assert.ok(scopeReading);
  const calls: RuntimeTask[] = [];
  const request = {
    ...runtime,
    scopeReading,
    async provide(task: RuntimeTask) {
      calls.push(task);
      return task.stage === "classify"
        ? JSON.stringify({ labels: ["fact", "condition"], evidence: text })
        : JSON.stringify({ norm: "mustNot", action, conditions: [local] });
    },
  };
  return { entry, request, calls };
}

test("a reviewed case heading and list introduction preserve the same local condition", async () => {
  for (const prefix of ["## For archived tickets\n- ", "For archived tickets:\n- "]) {
    const { entry, request, calls } = await review(prefix);
    const { proposal } = await coordinatePrerequisite(entry, request, options);
    assert.ok(proposal, prefix);
    assert.deepEqual(proposal.conditions, [archived, local]);
    assert.deepEqual(
      calls.map((c) => c.stage),
      ["propose", "challenge"],
    );
    assert.doesNotMatch(JSON.stringify(calls), /private|archived tickets/i);
    const rule = approveDirective(proposal, entry, { approved: true }, options);
    assert.deepEqual(rule.conditions, [archived, local]);
    assert.equal(rule.guardSource?.line, 4);
    assert.equal(rule.rank, options.rank);
    assert.equal(rule.scope, options.scope);
  }
});
