import assert from "node:assert/strict";
import test from "node:test";
import {
  approveReference,
  coordinateReference,
  type ReferenceRequest,
  type RuntimeTask,
} from "../src/index.ts";

const first = "Review the draft.";
const condition = "the editor has approved the final copy";
const second = "Publish it only when " + condition + ".";
const entry = {
  id: "private-id",
  kind: "prompt",
  holes: 0,
  source: { path: "private.md", line: 4, column: 1 },
  text: first + " " + second + "\nPublish the draft.\n\nPrivate appendix.",
};
const reply = JSON.stringify({
  antecedent: "a",
  reference: "b",
  object: "the draft",
  pronoun: "it",
});
const request: ReferenceRequest = {
  consent: true,
  start: first.length + 1,
  antecedentStart: 0,
  maxCalls: 2,
  maxTokens: 4096,
  maxOutputTokens: 128,
  models: {
    plan: "plan",
    classify: "classify",
    escalate: "escalate",
    propose: "one",
    challenge: "two",
  },
  countTokens: (text) => text.length,
  provide: async () => reply,
};

test("two independent citations let a reviewer bind the object without changing the source", async () => {
  const calls: RuntimeTask[] = [];
  const result = await coordinateReference(entry, {
    ...request,
    async provide(task) {
      calls.push(task);
      return reply;
    },
  });
  assert.equal(result.status, "proposed");
  assert.deepEqual(
    calls.map((t) => t.stage),
    ["propose", "challenge"],
  );
  assert.deepEqual(calls[1], { ...calls[0], stage: "challenge" });
  assert.doesNotMatch(JSON.stringify(calls), /private|Publish the draft\./i);
  assert.deepEqual(calls[0].evidence, { a: first, b: second });
  const proposal = result.proposal!;
  assert.deepEqual(proposal.antecedent, { start: 0, text: first });
  assert.equal(proposal.text, second);
  const rule = approveReference(proposal, entry, { approved: true });
  assert.equal(rule.action, "publish the draft");
  assert.equal(rule.norm, "mustNot");
  assert.equal(rule.conditions[0].positive, false);
  assert.equal(second.slice(rule.conditions[0].start, rule.conditions[0].end), condition);
  assert.throws(() => approveReference(proposal, entry, { approved: true }));
});

test("keeps earlier term offsets when the plural pronoun follows the guard", async () => {
  const prior = "Review the drafts.";
  const target = "If ready or approved, publish them.";
  const input = { ...entry, text: prior + "\r\n" + target };
  const result = await coordinateReference(input, {
    ...request,
    start: prior.length + 2,
    provide: async () => reply.replace("the draft", "the drafts").replace('"it"', '"them"'),
  });
  assert.equal(result.status, "proposed");
  const rule = approveReference(result.proposal!, input, { approved: true });
  assert.equal(rule.action, "publish the drafts");
  assert.equal(rule.source.line, 5);
  assert.deepEqual(
    rule.conditions.map((c) => [target.slice(c.start, c.end), c.anyOf]),
    [
      ["ready", 0],
      ["approved", 0],
    ],
  );
});

test("rejects ambiguous, partial and dependent readings before sharing any text", async () => {
  let calls = 0;
  const local = {
    ...request,
    provide: async () => {
      calls++;
      return reply;
    },
  };
  await assert.rejects(coordinateReference(entry, { ...local, consent: false as true }));
  for (const [prefix, target] of [
    ["Review the report. Review the draft. ", second],
    ["Review the draft and the report. ", second],
    ["If ready, review the draft. ", second],
    ["If ready:\n- Review the draft. ", second],
    ["Review the drafts. ", second],
    ["> Review the draft. ", second],
    ["Review the draft.\n\n", second],
    ["Review the draft. ", second + " This rule does not apply when waived."],
    ["Review the draft. ", second + " **This rule does not apply when waived.**"],
    ["Review the draft. ", second + "\n- This rule does not apply when waived."],
    ["Review the draft. ", second + "\n<!-- note -->\nThis rule does not apply when waived."],
    ["Review the draft. ", second + " This  rule does not apply when waived."],
    ["Review the draft. ", second + " This rule doesn't apply if waived."],
    ["Review the draft. ", second + "\n- [ ] Unless waived."],
    ["Review the draft. ", second + " Exception: emergencies."],
    ["Review the draft. ", second + " It does not apply if waived."],
    ["Review the draft. ", second + " Except when waived."],
    ["Review the draft. ", second + " **Except when waived.**"],
    ["Review the draft. ", second + " **Except** when waived."],
    ["Review the draft. ", second + "\n- Except _if_ waived."],
    ["Review the draft. ", second + " __Unless__ waived."],
    ["Review the draft. ", second + "\n- _Unless waived._"],
    ["Review the draft. ", second + "\n<!-- note -->\nExcept  when waived."],
    ["Review the draft. ", "Publish it only if signed and sign the report."],
    ["Review the draft. ", "Publish it only if ready\nunless blocked."],
    ["Review the draft. ", "Publish it only if ready or signed and approved."],
    ["Review the draft. ", "Publish it only if ${ready}."],
  ]) {
    const text = prefix + target;
    const result = await coordinateReference(
      { ...entry, text },
      {
        ...local,
        antecedentStart: prefix.toLowerCase().lastIndexOf("review"),
        start: prefix.length,
      },
    );
    assert.equal(result.status, "ineligible", text);
  }
  for (const input of [
    { ...entry, holes: 1 },
    { ...entry, branches: [{ source: entry.source, when: true }] },
  ])
    assert.equal((await coordinateReference(input, local)).status, "ineligible");
  assert.equal(calls, 0);
});

test("requires two independently validated answers before exposing a proposal", async () => {
  for (const [first, second, status] of [
    ["null", reply, "abstained"],
    [reply, "null", "disputed"],
    [reply, reply.replace("draft", "report"), "failed"],
    [reply, reply.replace('"a"', '"b"'), "failed"],
    [reply, reply.replace("{", '{"object":"the draft",'), "failed"],
    [reply, reply.replace("{", '{"approved":true,'), "failed"],
  ]) {
    const result = await coordinateReference(entry, {
      ...request,
      provide: async (t) => (t.stage === "propose" ? first : second),
    });
    assert.equal(result.status, status);
    assert.equal(result.proposal, undefined);
    assert.doesNotMatch(JSON.stringify(result), /private|draft|report/i);
  }
});

test("reserves review and binds each approval to the unchanged entry and authority", async () => {
  const cache = {
    project: "project",
    permissions: "user",
    schema: "one",
    store: new Map<string, string>(),
  };
  const options = { rank: 3, scope: "team" };
  const input = structuredClone(entry);
  const local = { ...request, cache };
  const limited = await coordinateReference(input, { ...local, maxCalls: 1 }, options);
  assert.equal(limited.status, "budget");
  assert.equal(limited.usage.calls, 0);
  const fresh = await coordinateReference(input, local, options);
  const replay = await coordinateReference(input, { ...local, maxCalls: 0 }, options);
  assert.deepEqual(replay.usage, { calls: 0, tokens: 0 });
  assert.equal(replay.status, "proposed");
  const proposal = fresh.proposal!;
  const yes = { approved: true } as const;
  assert.throws(() => approveReference({ ...proposal }, input, yes, options));
  assert.throws(() => approveReference(proposal, input, yes, { ...options, rank: 4 }));
  input.text += " Changed.";
  assert.throws(() => approveReference(proposal, input, yes, options));
  assert.equal(
    (await coordinateReference(input, { ...local, maxCalls: 0 }, options)).status,
    "budget",
  );
  assert.equal(approveReference(proposal, entry, yes, options).rank, 3);
});

test("an exception attached to a later rule does not block the reference", async () => {
  const text = first + " " + second + "\nPublish the draft. This rule does not apply when waived.";
  assert.equal((await coordinateReference({ ...entry, text }, request)).status, "proposed");
});
