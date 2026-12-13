import assert from "node:assert/strict";
import test from "node:test";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import {
  approvePromptMerge,
  checkPromptMerge,
  leanComparison,
  proposePromptMerge,
} from "../src/index.ts";

const fact = "The report is a PDF.";
const ban = "You must not publish the report.";
const permission = "If the editor approves, you may publish the report.";
const pair = `${ban}\n${permission}`;
const merged = "Do not publish the report by default, but you may if the editor approves.";
const omitted = "Do not publish the report.";
const entry = {
  source: { path: "report.md", line: 9, column: 2 },
  id: "report",
  kind: "prompt",
  holes: 0,
  text: `${fact}\n${pair}`,
};
const exception = {
  action: "publish the report",
  when: "the editor approves",
  authority: "editor",
  rank: 2,
};
const options = {
  scope: "review",
  authority: "owner",
  rank: 1,
  exceptions: [exception],
  facts: [fact],
  tokenizer: "gpt-tokenizer@3.4.0/o200k_base",
  countTokens: (s: string) => encode(s).length,
};

test("a merge preserves the permission only inside the reviewed scope", () => {
  const result = checkPromptMerge(entry, options);
  assert.ok(result?.recommend);
  assert.deepEqual(result.originals, [ban, permission]);
  assert.equal(result.proposed, merged);
  assert.equal(result.text, `${fact}\n${merged}`);
  assert.equal(result.reference.action, exception.action);
  assert.equal(result.when, exception.when);
  const { check, decisions } = result;
  assert.deepEqual(
    [check.before.tokens, check.after.tokens, check.saved, check.charactersSaved],
    [24, 22, 2, 11],
  );
  assert.ok(check.density);
  assert.deepEqual(
    decisions.examples.map((e) => [e.id, e.expected]),
    [
      ["outside.false", ["outside"]],
      ["outside.true", ["outside"]],
      ["inside.false", ["clear", "mustNot"]],
      ["inside.true", ["clear", "may"]],
    ],
  );
  assert.ok(decisions.preserved && decisions.noAdditions);
  assert.doesNotMatch(leanComparison(result.reference, result.candidate), /editor|report/);
});

test("dropped and strengthened permissions each have a counterexample", () => {
  for (const [proposed, added] of [
    [omitted, "mustNot"],
    [merged.replace("may", "must"), "must"],
  ]) {
    const result = checkPromptMerge(entry, options, proposed);
    assert.ok(result);
    if (proposed === omitted) assert.equal(result.check.after.tokens, 12);
    assert.equal(result.recommend, false);
    assert.equal(result.check.density, null);
    assert.deepEqual(result.decisions.inScope, { matched: 1, total: 2 });
    assert.deepEqual(result.decisions.witnesses, [
      { id: "inside.true", lost: ["may"], added: [added] },
    ]);
  }
});

test("the template works with a different action and needs a real token saving", () => {
  const text = "You must not send the invoice.\nIf finance approves, you may send the invoice.";
  const rule = { ...exception, action: "send the invoice", when: "finance approves" };
  const result = checkPromptMerge({ ...entry, text }, { ...options, exceptions: [rule] });
  assert.ok(result?.recommend);
  assert.equal(result.text, "Do not send the invoice by default, but you may if finance approves.");
  assert.equal(checkPromptMerge(entry, { ...options, countTokens: () => 10 })?.recommend, false);
});

test("uncertain text, nonadjacent lines and unreviewed exceptions block the merge", () => {
  for (const text of [
    entry.text + "\nWhat if it changes?",
    pair.replace("\n", "\n\n"),
    pair + "\n" + ban,
  ]) {
    assert.equal(checkPromptMerge({ ...entry, text }, options), null);
  }
  assert.equal(checkPromptMerge({ ...entry, holes: 1 }, options), null);
  assert.equal(checkPromptMerge(entry, { ...options, exceptions: [] }), null);
  assert.equal(
    checkPromptMerge(entry, { ...options, exceptions: [{ ...exception, rank: 1 }] }),
    null,
  );
  for (const proposed of [
    merged.replace("editor", "author"),
    merged.replace("publish", "send"),
    "Use judgment.",
  ]) {
    assert.equal(checkPromptMerge(entry, options, proposed), null);
  }
});

const selection = { start: fact.length + 1, text: pair, consent: true as const };
const approve = { approved: true as const };
test("an adapter sees only the authorized pair and cannot approve a different reading", async () => {
  const calls: unknown[] = [];
  const request = {
    ...selection,
    provide: async (...args: string[]) => {
      calls.push(args);
      return merged;
    },
  };
  for (const change of [{ start: 0 }, { text: entry.text }, { consent: false as const }]) {
    await assert.rejects(proposePromptMerge(entry, options, { ...request, ...change }));
  }
  await assert.rejects(proposePromptMerge({ ...entry, holes: 1 }, options, request));
  const result = await proposePromptMerge(entry, options, request);
  assert.deepEqual(calls, [[pair]]);
  assert.equal(result.proposed, merged);
  assert.throws(() => approvePromptMerge(result, { ...entry, text: pair }, options, approve));
  assert.throws(() => approvePromptMerge(result, entry, { ...options, scope: "draft" }, approve));
  assert.equal(approvePromptMerge(result, entry, options, approve).text, `${fact}\n${merged}`);
  assert.throws(() => approvePromptMerge(result, entry, options, approve));
});

test("unsafe suggestions fail the same check and provider errors stay private", async () => {
  const result = await proposePromptMerge(entry, options, {
    ...selection,
    provide: async () => omitted,
  });
  assert.equal(result.recommend, false);
  assert.throws(() => approvePromptMerge(result, entry, options, approve));
  for (const provide of [
    async () => merged + "\nPublish anyway.",
    async () => "x".repeat(4097),
    async () => {
      throw Error("private");
    },
  ]) {
    await assert.rejects(proposePromptMerge(entry, options, { ...selection, provide }), {
      message: "Invalid merge proposal.",
    });
  }
});

test("normalized identifiers cannot license a case-changing edit", () => {
  const text = pair.replaceAll("report", "PDF");
  const rule = { ...exception, action: "publish the pdf" };
  assert.equal(checkPromptMerge({ ...entry, text }, { ...options, exceptions: [rule] }), null);
  assert.equal(checkPromptMerge(entry, options, omitted.replace("report", "REPORT")), null);
});

test("a provider can repeat the action literally and save one token", async () => {
  const full = "Do not publish the report, but you may publish the report if the editor approves.";
  const result = await proposePromptMerge(entry, options, {
    ...selection,
    provide: async () => full,
  });
  assert.equal(result.check.saved, 1);
  assert.equal(result.recommend, true);
  assert.equal(checkPromptMerge(entry, options, full.replace("may publish", "may edit")), null);
  result.text = omitted;
  assert.throws(() => approvePromptMerge(result, entry, options, approve));
});

test("approval rechecks counts when the same callback changes behavior", async () => {
  let changed = false;
  const settings = {
    ...options,
    countTokens: (s: string) => (changed ? 10 : options.countTokens(s)),
  };
  const proposal = await proposePromptMerge(entry, settings, {
    ...selection,
    provide: async () => merged,
  });
  changed = true;
  assert.throws(() => approvePromptMerge(proposal, entry, settings, approve));
  changed = false;
  assert.equal(approvePromptMerge(proposal, entry, settings, approve).text, `${fact}\n${merged}`);
});

test("the token counter cannot approve the same proposal during approval", async () => {
  let onCount: (() => void) | undefined;
  const settings = {
    ...options,
    countTokens: (text: string) => {
      const callback = onCount;
      onCount = undefined;
      callback?.();
      return options.countTokens(text);
    },
  };
  const proposal = await proposePromptMerge(entry, settings, {
    ...selection,
    provide: async () => merged,
  });
  onCount = () => assert.throws(() => approvePromptMerge(proposal, entry, settings, approve));
  assert.equal(approvePromptMerge(proposal, entry, settings, approve).text, `${fact}\n${merged}`);
  assert.throws(() => approvePromptMerge(proposal, entry, settings, approve));
});

test("approval rejects input changes made by the token counter", async () => {
  const input = { ...entry };
  let onCount: (() => void) | undefined;
  const settings = {
    ...options,
    countTokens: (text: string) => {
      const callback = onCount;
      onCount = undefined;
      callback?.();
      return options.countTokens(text);
    },
  };
  const proposal = await proposePromptMerge(input, settings, {
    ...selection,
    provide: async () => merged,
  });
  onCount = () => {
    input.text += "\nDo not distribute the report.";
  };
  assert.throws(() => approvePromptMerge(proposal, input, settings, approve));
  input.text = entry.text;
  onCount = () => {
    proposal.text = omitted;
  };
  assert.throws(() => approvePromptMerge(proposal, input, settings, approve));
  proposal.text = `${fact}\n${merged}`;
  onCount = () => {
    settings.rank++;
  };
  assert.throws(() => approvePromptMerge(proposal, input, settings, approve));
  settings.rank--;
  assert.equal(approvePromptMerge(proposal, input, settings, approve).text, proposal.text);
});

test("both conditional positions and explicit fallbacks preserve all four decisions", () => {
  for (const proposed of [
    "Do not publish the report, but you may if the editor approves.",
    "You may publish the report if the editor approves, otherwise do not publish the report.",
    "If the editor approves, you may publish the report; otherwise, you must not.",
    "If the editor approves, you may publish the report. Otherwise, do not publish the report.",
    "You may publish the report if the editor approves. If not, do not.",
  ]) {
    const result = checkPromptMerge(entry, options, proposed);
    assert.ok(result?.decisions.preserved && result.decisions.noAdditions, proposed);
    assert.ok(result.check.density, proposed);
    assert.equal(result.recommend, encode(proposed).length < encode(pair).length, proposed);
  }
});

test("source order survives consent and a shared quote can represent either order", async () => {
  const trailing = "You may publish the report if the editor approves.";
  for (const text of [permission + "\n" + ban, trailing + "\r\n" + ban, ban + "\n" + trailing]) {
    const input = { ...entry, text };
    const proposal = await proposePromptMerge(input, options, {
      consent: true,
      start: 0,
      text,
      provide: async (selected) => {
        assert.equal(selected, text);
        return "Do not publish the report, but you may if the editor approves.";
      },
    });
    assert.deepEqual(proposal.originals, text.split(/\r?\n/));
    assert.ok(proposal.recommend);
    assert.deepEqual(
      proposal.reference.rules.map((rule) => rule.source?.line),
      [9, 10],
    );
    assert.deepEqual(
      proposal.candidate.rules.map((rule) => rule.source?.line),
      [9, 9],
    );
  }
});

test("a fallback requires the same action, guard and force", () => {
  const branch =
    "If the editor approves, you may publish the report. Otherwise, do not publish the report.";
  const stronger = checkPromptMerge(entry, options, branch.replace("may", "must"));
  assert.deepEqual(stronger?.decisions.witnesses, [
    { id: "inside.true", lost: ["may"], added: ["must"] },
  ]);
  assert.equal(stronger?.recommend, false);
  for (const proposed of [
    "Do not publish the report unless the editor approves.",
    "You may publish the report only if the editor approves.",
    branch.replace("do not publish", "do not send"),
    branch.replace("do not", "do"),
    branch.replace("editor", "author"),
    branch.replace("editor approves", "editor does not approve"),
    branch.replace("may", "may not"),
    branch + " Save it.",
    branch.replace("Otherwise", "Sometimes"),
    branch.replace("Otherwise", "Otherwise, if ready"),
  ])
    assert.ok(!checkPromptMerge(entry, options, proposed)?.recommend, proposed);
});

test("unless lifts the ban without granting permission", async () => {
  for (const prefix of ["Do not", "You must not"]) {
    const proposed = `${prefix} publish the report unless the editor approves.`;
    const result = await proposePromptMerge(entry, options, {
      ...selection,
      provide: async () => proposed,
    });
    assert.equal(result.recommend, false);
    assert.equal(result.check.density, null);
    assert.deepEqual(result.candidate.rules[0].cases, ["inside.false"]);
    assert.deepEqual(result.decisions.witnesses, [
      { id: "inside.true", lost: ["clear", "may"], added: ["gap"] },
    ]);
    assert.throws(() => approvePromptMerge(result, entry, options, approve));
    for (const edited of [
      proposed.replace("the editor", "the author"),
      proposed.replace("unless", "unless not"),
      proposed.replace("unless", "unless only"),
      proposed.replace("publish", "edit"),
    ])
      assert.equal(checkPromptMerge(entry, options, edited), null);
  }
});
