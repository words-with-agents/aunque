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

const description = "Invoices appear only when finance approves the adjustment.";

test("reviewed topics allow a full clause after a plain list sibling and a semicolon", async () => {
  for (const prefix of [
    "## Billing\n- Hidden sibling.\n- Hidden prefix; ",
    "## Billing\n1. Hidden sibling.\n2. Hidden prefix; ",
    "## Billing\n• Hidden sibling.\n• Hidden prefix; ",
  ]) {
    const { entry, request, calls } = await review(
      prefix,
      description,
      prefix.includes("•") ? "\n• Hidden suffix." : "\n- Hidden suffix.",
      "topic",
    );
    const classify = { ...request, mode: "classify" as const };
    const prior = await coordinatePrerequisite(
      entry,
      { ...classify, scopeReading: undefined },
      options,
    );
    assert.equal(prior.status, "ineligible");
    const result = await coordinatePrerequisite(entry, classify, options);
    assert.equal(result.status, "classified");
    assert.equal(result.proposal, undefined);
    assert.deepEqual(
      calls.map((c) => [c.stage, c.context, c.text]),
      [["classify", "Billing", description]],
    );
    assert.doesNotMatch(JSON.stringify(calls), /private|hidden/i);
  }
});

test("keeps restrictions from siblings, checkboxes and notes local", async () => {
  for (const sibling of [
    "The following rule applies only when approved.",
    "[x] When approved.",
    "**When** approved.",
    "This rule does not apply to archived invoices.",
    "For approved invoices.",
    "The following is an example.",
  ]) {
    const { entry, request, calls } = await review(
      "## Billing\n- " + sibling + "\n- Check status; ",
      description,
      "",
      "topic",
    );
    const result = await coordinatePrerequisite(entry, { ...request, mode: "classify" }, options);
    assert.equal(result.status, "ineligible", sibling);
    assert.equal(calls.length, 0);
  }
  for (const tail of [
    "\n- Approval is optional.",
    "\n- This rule applies unless waived.",
    "\n- The previous rule does not apply when waived.",
    "\n- Skip this rule if waived.",
    "\n\n> [!NOTE]\n> Unless waived.",
    "\n\n## Note\nUnless waived.",
    "\n\n##  Note\n- This rule does not apply when waived.",
    "\n\n## Approval notes\nApproval is optional in emergencies.",
    "\n\n### Waivers\n- This rule does not apply when waived.",
    "\n\n## Waivers\n- This rule does not apply when waived.",
    "\n\n## Exceptions\nArchived tickets may be escalated without approval.",
    "\n\n## Waivers\nApproval is optional in emergencies.",
    "\n\n## Approval waivers\nApproval is optional in emergencies.",
    "\n\n## Other details\nUnless waived.",
    "\n\n## Emergency handling\nThe previous rule does not apply when waived.",
    "\n\n## Emergency handling\n- When waived, the preceding rule doesn't apply.",
    "\n\n## Emergency handling\nHowever, for emergencies, then the above restriction does not apply.",
  ]) {
    const { entry, request, calls } = await review("## For archived tickets\n- ", sentence, tail);
    const result = await coordinatePrerequisite(entry, request, options);
    assert.equal(result.status, "ineligible", tail);
    assert.equal(calls.length, 0);
  }
});

test("an invisible heading cannot end a reviewed case section", async () => {
  for (const hidden of ["```md\n## Billing\n```", "<!--\n## Billing\n-->"]) {
    const { entry, request, calls } = await review(
      "## For archived tickets\n- ",
      sentence,
      "\n- Read the ticket.\n\n" + hidden + "\n\n- This rule does not apply when waived.",
    );
    assert.equal((await coordinatePrerequisite(entry, request, options)).status, "ineligible", hidden);
    assert.equal(calls.length, 0);
  }
});

test("a peer heading ends the reviewed case section", async () => {
  for (const billing of [
    "Review the invoice.",
    "Refund approvals are optional.",
    "Finance approval is optional for invoice corrections.",
  ]) {
    const { entry, request } = await review(
      "## For archived tickets\n- ",
      sentence,
      "\n\n## Billing\n" + billing,
    );
    assert.equal((await coordinatePrerequisite(entry, request, options)).status, "proposed", billing);
  }
});

test("an approval waiver under a peer heading blocks a reviewed proposal", async () => {
  const { entry, request, calls } = await review(
    "## For archived tickets\n- ",
    sentence,
    "\n\n## Emergency handling\nThe editor approval requirement above is optional during emergencies.",
  );
  assert.equal((await coordinatePrerequisite(entry, request, options)).status, "ineligible");
  assert.equal(calls.length, 0);
});

test("approval optionality is not plain context in a reviewed topic", async () => {
  for (const [prefix, suffix] of [
    ["## Billing\n- The approval requirement is optional; ", ""],
    ["## Billing\n- The approval requirement is optional.\n- ", ""],
    ["## Billing\n- ", "\n- The approval requirement is optional."],
  ]) {
    const { entry, request, calls } = await review(prefix, description, suffix, "topic");
    const result = await coordinatePrerequisite(entry, { ...request, mode: "classify" }, options);
    assert.equal(result.status, "ineligible", prefix + suffix);
    assert.equal(calls.length, 0);
  }
});

test("neither topics nor unrelated objects authorize a rule", async () => {
  for (const [prefix, role] of [
    ["## For archived tickets\n- ", "topic"],
    ["## Billing\n- ", "restriction"],
    ["## Billing\n- ", "topic"],
    ["## For archived invoices\n- ", "restriction"],
    ["For archived tickets and drafts:\n- ", "restriction"],
  ]) {
    const { entry, request, calls } = await review(prefix, sentence, "", role);
    assert.equal((await coordinatePrerequisite(entry, request, options)).status, "ineligible");
    assert.equal(calls.length, 0);
  }
  const { entry, request, calls } = await review(
    "## Billing\n- For archived invoices; ",
    description,
    "",
    "topic",
  );
  const result = await coordinatePrerequisite(entry, { ...request, mode: "classify" }, options);
  assert.equal(result.status, "ineligible");
  assert.equal(calls.length, 0);
});

test("rejects edited, copied or unauthorized readings before asking a sentence reader", async () => {
  const { entry, request, calls } = await review("## For archived tickets\n- ");
  const changed = { ...entry, text: entry.text.replace("archived", "rejected") };
  const copied = { ...request, scopeReading: structuredClone(request.scopeReading) };
  for (const result of [
    await coordinatePrerequisite(changed, request, options),
    await coordinatePrerequisite(entry, copied, options),
    await coordinatePrerequisite(entry, { ...request, context: false }, options),
    await coordinatePrerequisite(entry, request, { ...options, rank: 6 }),
  ])
    assert.equal(result.status, "ineligible");
  assert.equal(calls.length, 0);
});

test("preserves nested exceptions through both readers and rejects dissent", async () => {
  const { entry, request } = await review("## For archived tickets\n- Unless waived:\n  - ");
  const disputed = await coordinatePrerequisite(
    entry,
    {
      ...request,
      provide: async (task) => (task.stage === "challenge" ? "null" : request.provide(task)),
    },
    options,
  );
  assert.equal(disputed.status, "disputed");
  assert.equal(disputed.proposal, undefined);
  const { proposal } = await coordinatePrerequisite(entry, request, options);
  assert.ok(proposal);
  const rule = approveDirective(proposal, entry, { approved: true }, options);
  assert.deepEqual(rule.conditions, [
    archived,
    { atom: "waived", positive: false, exception: true },
    local,
  ]);
});
