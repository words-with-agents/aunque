import assert from "node:assert/strict";
import { test } from "node:test";
import {
  approveDirective,
  coordinatePrerequisite,
  proposeDirective,
  scan,
  type PrerequisiteRequest,
  type RuntimeTask,
} from "../src/index.ts";

const action = "Escalate the ticket";
const atom = "the editor accepts the final response";
const sentence = action + " only when " + atom + ".";
const uncertain = "Reconcile the invoice only when finance approves the adjustment.";
const local = { atom, positive: false, exception: false };
const reply = JSON.stringify({ norm: "mustNot", action, conditions: [local] });

function withScope(prefix: string, text = sentence, suffix = "") {
  const entry = {
    id: "private-id",
    kind: "prompt",
    holes: 0,
    source: { path: "private.md", line: 4, column: 1 },
    text: prefix + text + suffix,
  };
  const calls: RuntimeTask[] = [];
  const request: PrerequisiteRequest = {
    context: true,
    consent: true,
    start: prefix.length,
    models: { plan: "a", classify: "b", escalate: "c", propose: "d", challenge: "e" },
    maxCalls: 2,
    maxTokens: 10000,
    maxOutputTokens: 256,
    countTokens: (t) => t.length,
    async provide(task) {
      calls.push(task);
      return task.stage === "classify"
        ? JSON.stringify({ labels: ["instruction", "condition"], evidence: text })
        : reply;
    },
  };
  return { entry, request, calls };
}

test("inherits cited guards without asking readers to rewrite them", async () => {
  const { entry, request, calls } = withScope(
    "## If approved\r\n- Unless blocked:\r\n  1. ",
    sentence,
    "\r\n  2. Hidden sibling.",
  );
  const options = { scope: "editor", rank: 2 };
  const result = await coordinatePrerequisite(entry, request, options);
  assert.equal(result.status, "proposed");
  assert.deepEqual(
    calls.map((c) => [c.stage, c.text]),
    [
      ["propose", sentence],
      ["challenge", sentence],
    ],
  );
  assert.doesNotMatch(JSON.stringify(calls), /private|hidden|blocked|If approved/i);
  const conditions = [
    { atom: "approved", positive: true, exception: false },
    { atom: "blocked", positive: false, exception: true },
    local,
  ];
  const proposal = result.proposal!;
  assert.deepEqual(proposal.conditions, conditions);
  const yes = { approved: true } as const;
  const changed = { ...entry, text: entry.text.replace("approved", "archived") };
  assert.throws(() => approveDirective(proposal, changed, yes, options));
  assert.throws(() => approveDirective(proposal, entry, yes, { ...options, rank: 1 }));
  const rule = approveDirective(proposal, entry, yes, options);
  assert.deepEqual(rule.conditions, conditions);
  assert.deepEqual(rule.guardSource, { ...entry.source, line: 5, column: 3 });
  assert.equal(rule.rank, 2);
  assert.equal(rule.scope, "editor");
  assert.throws(() => approveDirective(proposal, entry, yes, options));
});

test("shares headings for classification, keeping adjacent sentences local", async () => {
  for (const prefix of ["Invoices arrive weekly. ", "Hidden prefix. ", ""]) {
    const { entry, request, calls } = withScope(
      "# Workflow\n## Billing\n- " + prefix,
      uncertain,
      "\n- Hidden sibling.\n## Unrelated",
    );
    const result = await coordinatePrerequisite(entry, { ...request, mode: "classify" });
    assert.equal(result.status, "classified");
    assert.equal(result.proposal, undefined);
    assert.deepEqual(
      calls.map((c) => [c.stage, c.text, c.context]),
      [["classify", uncertain, "Workflow\nBilling"]],
    );
    assert.doesNotMatch(JSON.stringify(calls), /private|hidden|unrelated|invoices arrive weekly/i);
  }
});

for (const mode of ["classify", "propose"] as const) {
  test(`${mode} retains literal source provenance through the snapshot`, async () => {
    const text = mode === "classify" ? uncertain : sentence;
    const { entry, request, calls } = withScope("## If approved\n- ", text);
    const [decoded] = scan([
      { path: "inline.ts", text: `generateText({prompt: ${JSON.stringify(entry.text)}})` },
    ]).entries;
    assert.equal(decoded.text, entry.text);
    assert.equal(
      (await coordinatePrerequisite(decoded, { ...request, mode })).status,
      "ineligible",
    );
    assert.equal(calls.length, 0);
    const [literal] = scan([{ path: "literal.md", text: entry.text }]).entries;
    assert.equal(
      (await coordinatePrerequisite(literal, { ...request, mode })).status,
      mode === "classify" ? "classified" : "proposed",
    );
  });

  test(`${mode} keeps previous sibling items out of the request`, async () => {
    const heading = mode === "classify" ? "Billing" : "If approved";
    const text = mode === "classify" ? uncertain : sentence;
    const { entry, request, calls } = withScope(`## ${heading}\n- Review the draft.\n- `, text);
    const result = await coordinatePrerequisite(entry, { ...request, mode });
    assert.equal(result.status, mode === "classify" ? "classified" : "proposed");
    assert.doesNotMatch(JSON.stringify(calls), /Review the draft/i);
    if (mode === "classify") assert.equal(calls[0].context, "Billing");
    else
      assert.deepEqual(
        result.proposal?.conditions.map(({ atom }) => atom),
        ["approved", atom],
      );
  });
}

test("classification quotes a list introduction and proposals require a supported guard", async () => {
  const { entry, request, calls } = withScope("## Billing\nIf approved:\n- ", uncertain);
  const classification = await coordinatePrerequisite(entry, { ...request, mode: "classify" });
  assert.equal(classification.status, "classified");
  assert.equal(calls[0].context, "Billing\nIf approved:");
  const free = withScope("## Billing\n- ");
  assert.equal((await coordinatePrerequisite(free.entry, free.request)).status, "ineligible");
  assert.equal(free.calls.length, 0);
});

test("direct proposals cannot authorize inherited guards", async () => {
  const { entry, request } = withScope("## If approved\n- ");
  const direct = { ...request, text: sentence, provide: async () => reply };
  await assert.rejects(proposeDirective(entry, direct), /independent/);
});

for (const mode of ["classify", "propose"] as const) {
  const text = mode === "classify" ? uncertain : sentence;

  test(`${mode} keeps an uncited document preamble local`, async () => {
    for (const section of ["", "## Earlier section\nAn unrelated note.\n\n"]) {
      const { entry, request, calls } = withScope(
        "The following rules apply only to archived tickets.\n\n" + section + "## If approved\n- ",
        text,
      );
      const result = await coordinatePrerequisite(entry, { ...request, mode });
      assert.equal(result.status, "ineligible");
      assert.equal(calls.length, 0);
    }
  });

  for (const suffix of [
    " However, this rule does not apply when waived.",
    "\n- If waived, then this rule does not apply.",
    "\n\n### Waivers\nThis rule does not apply when waived.",
  ]) {
    test(`${mode} keeps an adjacent waiver local: ${suffix.trim().replaceAll("\n", " ")}`, async () => {
      const { entry, request, calls } = withScope("## If approved\n- ", text, suffix);
      const result = await coordinatePrerequisite(entry, { ...request, mode });
      assert.equal(result.status, "ineligible");
      assert.equal(calls.length, 0);
    });
  }

  test(`${mode} accepts closing hashes on cited ATX headings`, async () => {
    const { entry, request, calls } = withScope(
      "## Earlier section\r\nAn unrelated note.\r\n\r\n## If approved ##\r\n### Unless blocked ###\r\n- ",
      text,
    );
    const result = await coordinatePrerequisite(entry, { ...request, mode });
    if (mode === "classify") {
      assert.equal(result.status, "classified");
      assert.equal(calls[0].context, "If approved\nUnless blocked");
    } else {
      assert.equal(result.status, "proposed");
      assert.deepEqual(result.proposal?.conditions.map((condition) => condition.atom), [
        "approved",
        "blocked",
        atom,
      ]);
    }
  });
}

test("keeps skipped context, uncertain guards and nearby exceptions local", async () => {
  for (const mode of ["classify", "propose"] as const) {
    for (const body of [
      "If approved\n- X",
      "If approved.\n\n- X",
      "Only for archived tickets\n- X",
      "Apply the following rules only when approved.\n- X",
      "## If approved\n- Unless waived. If ready:\n  - X",
      "## If approved\n- This rule does not apply when waived. If ready:\n  - X",
      "## If approved\n- X\n- [x] Unless waived.",
      "## If approved\n- Unless waived.\n- X",
      "## If approved\nOnly for archived tickets.\n- Review the draft.\n- X",
      "## If approved\n- X\n- [X] **Exceptions:** privileged requests.",
      "## If approved\n- X\n- Note: This rule does not apply when waived.",
      "## If approved\n- X\n- Important note: This rule does not apply when waived.",
      "## If approved\n- X\n- If waived, this rule does not apply.",
      "## If approved\n- X\n- This restriction does not apply when waived.",
      "## If approved\n- X\n- When waived, this restriction doesn't apply.",
      "## If approved\n- X\n\n### When waived\nThis rule does not apply.",
      "## If approved\r\n- X\r\n\r\n### If waived\r\n\r\n- Note: This restriction doesn’t apply.",
      "## If approved\n- X\n- Note: The rule does not apply when waived.",
      "## If approved\n- X\n- For waived tickets, this rule does not apply.",
      "## If approved\n- X\n- [ ] Unless waived.",
      "## If approved\n- X Unless waived.",
      "## If approved\n- X\n\n## Exceptions\nThis rule does not apply when waived.",
      "## If approved\n- Example: X",
      "## If approved and ready\n- X",
      "## If approved\n- X\n  unless waived.",
      "## If approved\n- X\n  - Extra condition.",
      "## If approved\n- X\n  1. Unless waived.",
      "## Bad example\n- X",
      "## Examples\n- X",
      "> X",
      "~~~\nX",
    ]) {
      const offset = body.indexOf("X");
      const prefix = body.slice(0, offset);
      const suffix = body.slice(offset + 1);
      const { entry, request, calls } = withScope(
        prefix,
        mode === "classify" ? uncertain : sentence,
        suffix,
      );
      const result = await coordinatePrerequisite(entry, { ...request, mode });
      assert.equal(result.status, "ineligible", body);
      assert.equal(calls.length, 0, body);
    }
  }
});

test("classification preserves punctuation in the quote and checks authority before sharing", async () => {
  const text = "Invoices appear only when finance approves the adjustment, in writing.";
  const { entry, request, calls } = withScope("## Billing\n- ", text);
  const classify = { ...request, mode: "classify" as const };
  for (const context of [undefined, false, "yes" as unknown as true]) {
    const result = await coordinatePrerequisite(entry, { ...classify, context });
    assert.equal(result.status, "ineligible");
  }
  await assert.rejects(coordinatePrerequisite(entry, { ...classify, consent: false as true }));
  assert.equal(calls.length, 0);
  const classified = await coordinatePrerequisite(entry, classify);
  assert.equal(classified.status, "classified");
  assert.equal(calls[0].text, text);
  assert.equal(calls[0].context, "Billing");
  const failed = await coordinatePrerequisite(entry, {
    ...classify,
    provide: async () => JSON.stringify({ labels: ["fact"], evidence: text.replace(",", "") }),
  });
  assert.equal(failed.status, "failed");
});

test("rechecks inherited polarity on edits and honors a dissenting reader", async () => {
  const { entry, request } = withScope("## If not approved\n- ");
  const cache = {
    project: "p",
    permissions: "read",
    schema: "one",
    store: new Map<string, string>(),
  };
  const proposal = await coordinatePrerequisite(entry, { ...request, cache });
  assert.deepEqual(proposal.proposal?.conditions[0], {
    atom: "approved",
    positive: false,
    exception: false,
  });
  const replay = { ...request, cache, maxCalls: 0 };
  assert.equal((await coordinatePrerequisite(entry, replay)).status, "proposed");
  const edited = { ...entry, text: entry.text.replace("approved", "archived") };
  assert.equal((await coordinatePrerequisite(edited, replay)).status, "budget");
  const disputed = await coordinatePrerequisite(entry, {
    ...request,
    provide: async (t) => (t.stage === "challenge" ? "null" : reply),
  });
  assert.equal(disputed.status, "disputed");
  assert.equal(disputed.proposal, undefined);
});
