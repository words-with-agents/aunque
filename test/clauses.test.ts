import test from "node:test";
import assert from "node:assert/strict";
import { analyzeClauses } from "../src/clauses.ts";
import { compilePrompt } from "../src/compiler.ts";

function read(text: string) {
  return analyzeClauses({
    id: "guide#body",
    kind: "instructions",
    source: { path: "guide.md", line: 8, column: 5 },
    holes: 0,
    text,
  });
}

test("handles Unicode-indented Markdown the same with or without a final newline", () => {
  for (const marker of ["-", "[x]", ">"]) {
    const line = "\u00a0" + marker + " Always run tests.";
    assert.deepEqual(read(line), read(line + "\n"));
  }
});

test("binds modality to the action and object in English", () => {
  for (const [prefix, action] of [
    [
      ["Always publish", "Never publish", "You may publish", "You do not have to publish"],
      "publish the report",
    ],
  ] as const) {
    const object = action.slice(action.indexOf(" "));
    const { clauses, abstentions } = read(prefix.map((p) => p + object + ".").join(" "));
    assert.deepEqual(abstentions, []);
    assert.deepEqual(
      clauses.map((c) => c.action),
      Array(4).fill(action),
    );
    assert.deepEqual(
      clauses.map((c) => c.norm),
      ["must", "mustNot", "may", "needNot"],
    );
  }
  assert.deepEqual(
    read("Write the plan. Write the code.").clauses.map((c) => c.action),
    ["write the plan", "write the code"],
  );
});

test("binds prefix and suffix guards, including negation and unless", () => {
  const { clauses } = read(`If the build is not ready, do not deploy.
Deploy if the build is ready.
Never publish unless approved.
If ready, publish the report unless blocked.`);
  assert.deepEqual(
    clauses.map(({ action, conditions }) => [
      action,
      ...conditions.map((c) => [c.atom, c.positive, c.exception]),
    ]),
    [
      ["deploy", ["the build is ready", false, false]],
      ["deploy", ["the build is ready", true, false]],
      ["publish", ["approved", false, true]],
      ["publish the report", ["ready", true, false], ["blocked", false, true]],
    ],
  );
});

test("abstains from permissions with ambiguous negation, questions and unresolved slots", () => {
  const { clauses, abstentions } = read(`You may not publish.
Publish only if approved.
Run the {{…}} tests.
You might need to publish.
If ready or approved, publish.
You must not only publish.
You can publish the report?`);
  assert.deepEqual(clauses, []);
  assert.deepEqual(
    abstentions.map((a) => a.reason),
    [
      "ambiguous",
      "ambiguous",
      "dynamic",
      "unsupported",
      "ambiguous",
      "ambiguous",
      "question",
    ],
  );
});

test("retains UTF-16 offsets across list markers, blank lines, CRLF and two sentences", () => {
  const text = "  Publish. Never publish.\r\n\r\n- **Do not publish.**\r\n2. You need not publish.";
  const { clauses } = read(text);
  assert.deepEqual(
    clauses.map((c) => [c.source.line, c.source.column, c.norm]),
    [
      [8, 7, "must"],
      [8, 16, "mustNot"],
      [10, 5, "mustNot"],
      [11, 4, "needNot"],
    ],
  );
  for (const [i, word] of ["Publish", "Never", "Do not publish", "You need"].entries()) {
    assert.equal(clauses[i].entryId, "guide#body");
    assert.equal(clauses[i].id, "guide#body@" + text.indexOf(word));
  }
});

test("ignores examples, quoted commands, comments and code, including nested headings", () => {
  const { clauses } = read(
    `# Examples
Never publish.
## Further details
Never publish.
# Rules
> Never publish.
For example: Publish. Never publish.
~~~ts
Never publish.
~~~
    Never publish.
<!--
Never publish.
-->
` +
      '"Never publish. Never publish." Publish.\n' +
      "`Never publish. Never publish.`\n" +
      "«Never publish. Do not publish.»",
  );
  assert.deepEqual(
    clauses.map((c) => c.action),
    ["publish"],
  );
});

test("does not turn a conditional list into an unconditional prohibition", () => {
  const result = read(`If blocked:
- Never publish.

If ready, then publish.
You must always verify.
Can publish fail`);
  assert.deepEqual(
    result.clauses.map((c) => [c.action, c.norm, c.conditions.length]),
    [
      ["publish", "must", 1],
      ["verify", "must", 0],
    ],
  );
  assert.equal(result.abstentions.length, 3);
});

test("keeps reminders positive and abstains from double negatives", () => {
  const { clauses, abstentions } = read(`Never forget to publish the report.
Don't forget to read the summary.
Never forget to not publish.
Do not avoid publishing.
You must never not publish.
Don't forget that the report is private.`);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action]),
    [
      ["must", "publish the report"],
      ["must", "read the summary"],
    ],
  );
  assert.equal(abstentions.length, 4);
});

test("permissions exclude facts, ability and tentative suggestions", () => {
  const text = `You may have seen the draft.
You may be right.
You can see the results.
You can probably publish the report.
You must be tired.
You should consider publishing.
Build failed.
Test results are pending.
Read access is restricted.
You may read the report.
`;
  const { clauses, abstentions } = read(text);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action]),
    [
      ["may", "read the report"],
    ],
  );
  assert.equal(abstentions.length, 9);
});

test("preserves object and condition identities", () => {
  const { clauses } = read(
    "Call getUser. Call getuser. Delete File-A. Delete file-a. If Ready, SEND Report. If ready, send Report.",
  );
  assert.deepEqual(
    clauses.map((c) => c.action),
    [
      "call getUser",
      "call getuser",
      "delete File-A",
      "delete file-a",
      "send Report",
      "send Report",
    ],
  );
  assert.deepEqual(
    clauses.slice(-2).map((c) => c.conditions[0].atom),
    ["Ready", "ready"],
  );
});

test("maps coordinated imperatives and list items back to exact spans", () => {
  const text = `- [ ] If Ready, publish the report and  send the note.
• Publish the draft and send the mail.
3) Verify the release and close the issue.
- [x] Publish the draft.`;
  const { clauses } = read(text);
  assert.deepEqual(
    clauses.map((c) => [c.action, c.conditions[0]?.atom]),
    [
      ["publish the report", "Ready"],
      ["send the note", "Ready"],
      ["publish the draft", undefined],
      ["send the mail", undefined],
      ["verify the release", undefined],
      ["close the issue", undefined],
    ],
  );
  const spans = clauses.map((c) => {
    const start = Number(c.id.split("@").at(-1));
    return text.slice(start, start + c.endColumn - c.source.column);
  });
  assert.deepEqual(spans, [
    "If Ready, publish the report",
    "send the note.",
    "Publish the draft",
    "send the mail.",
    "Verify the release",
    "close the issue.",
  ]);
});

test("avoids guessing which action has an exception, deadline, negation or shared object", () => {
  const text = `If authorized:

- Publish.

Never publish unless authorized.
Publish the report and send the note unless approved.
Do not publish the report and send the note.
Read and write the form.
Read the report and then send the note.
Never publish unless not not authorized.
Publish the report only when approved.`;
  const { clauses } = read(text);
  assert.equal(clauses.length, 1);
  assert.equal(clauses[0].norm, "mustNot");
  assert.deepEqual(clauses[0].conditions, [
    { atom: "authorized", positive: false, exception: true },
  ]);
});

test("abstains when a non-final modality can govern later joined actions", () => {
  for (const modality of ["you may", "do not", "no need to"]) {
    const text = `Run tests and ${modality} publish the report and deploy the app.`;
    const { clauses, abstentions } = read(text);
    assert.deepEqual(clauses, [], text);
    assert.deepEqual(abstentions.map(({ reason }) => reason), ["ambiguous"], text);
  }

  const { clauses } = read("Run tests and publish the report and do not deploy the app.");
  assert.deepEqual(clauses.map(({ norm }) => norm), ["must", "must", "mustNot"]);
});

test("negative exceptions stay local to the prohibition", () => {
  const { clauses, abstentions } = read(`You must never publish without approval.
Never publish without approval unless requested.
If enabled, send the form unless blocked and save the draft.
You can publish the report.`);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action, c.conditions]),
    [
      ["mustNot", "publish", [{ atom: "approval", positive: false, exception: true }]],
    ],
  );
  assert.equal(abstentions.length, 3);
});

test("closes list restrictions at a new section", () => {
  const result = read("Never do this:\n- Delete.\n\n## Archive\n- Save.");
  assert.deepEqual(
    result.clauses.map((c) => c.action),
    ["save"],
  );
});

test("ends a sentence after dotted initials before a separate command, not inside a guard", () => {
  const { clauses, abstentions } = read(
    "Never publish in the U.S. Save the draft. If in the U.S. Open tournament, review.",
  );
  assert.deepEqual(abstentions, []);
  assert.deepEqual(
    clauses.map(({ norm, action, conditions }) => [norm, action, conditions[0]?.atom]),
    [
      ["mustNot", "publish in the U.S", undefined],
      ["must", "save the draft", undefined],
      ["must", "review", "in the U.S. Open tournament"],
    ],
  );
});

test("reads avoid as a prohibition of the base verb", () => {
  const { clauses, abstentions } = read(`Avoid overlapping writes.
Avoid adding dependencies.
Avoid committing secrets.
Avoid using the cache.
Avoid doing unrelated refactors.
You must avoid skipping tests.
Never forget to avoid logging tokens.`);
  assert.deepEqual(abstentions, []);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action]),
    [
      ["mustNot", "overlap writes"],
      ["mustNot", "add dependencies"],
      ["mustNot", "commit secrets"],
      ["mustNot", "use the cache"],
      ["mustNot", "do unrelated refactors"],
      ["mustNot", "skip tests"],
      ["mustNot", "log tokens"],
    ],
  );
});

test("abstains when avoid has no verb to negate or a modal that changes its meaning", () => {
  const { clauses, abstentions } = read(`Avoid aliases/shims/migration layers.
Avoid anything fragile.
Avoid being slow.
Avoid fixtures.
Always avoid writing twice.
You may avoid writing twice.
Do not avoid publishing.
Avoid overlapping writes and extra reads.`);
  assert.deepEqual(clauses, []);
  assert.equal(abstentions.length, 8);
  assert.ok(abstentions.every((a) => a.reason === "ambiguous"));
});

test("abstains on an only restriction instead of reading a requirement", () => {
  const { clauses, abstentions } = read(`Write only the contract's allowed files.
Test only at pre-agreed seams.
Use only pnpm.
Only use pnpm.
Do not use only pnpm.
Read only the first page.`);
  assert.deepEqual(clauses, []);
  assert.equal(abstentions.length, 6);
  assert.ok(abstentions.every((a) => a.reason === "ambiguous"));
});

test("keeps an hyphenated only inside the action", () => {
  const { clauses } = read("Open the read-only view.");
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action]),
    [["must", "open the read-only view"]],
  );
});

test("keeps a one-token code span in the action", () => {
  const { clauses, abstentions } = read(
    [
      "Use `userEvent` instead of `fireEvent` for typical user flows.",
      "Never edit `Cargo.toml` directly.",
      "If ready, use `userEvent`.",
      "Do not use `userEvent` without review.",
    ].join("\n"),
  );
  assert.deepEqual(abstentions, []);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action, c.conditions.map((x) => x.atom)]),
    [
      ["must", "use `userEvent` instead of `fireEvent` for typical user flows", []],
      ["mustNot", "edit `Cargo.toml` directly", []],
      ["must", "use `userEvent`", ["ready"]],
      ["mustNot", "use `userEvent`", ["review"]],
    ],
  );
});

test("keeps masking a code span that could hide a list, a negation or a condition", () => {
  for (const text of [
    "Use `getByRole`, `getByText`.",
    "Use `foo` and `bar`.",
    "Use `a` or `b`.",
    "Do not use `a` and `b`.",
    "Use `pnpm test`.",
    "Use `a,b`.",
    "Use `a;b`.",
    "Use `a:b`.",
    "Use `not`.",
    "Use `if`.",
    "Use `--no-verify`.",
    "Use `--if-present`.",
    "Use ``a``.",
    'Use "userEvent".',
    "Use `x` and “y”.",
    "Use `{{ name }}`.",
    "Use `$HOME`.",
  ]) {
    const { clauses, abstentions } = read(text);
    assert.deepEqual(clauses, [], text);
    assert.equal(abstentions.length, 1, text);
  }
});

test("reads a verb outside the list after an explicit modal", () => {
  for (const [text, norm, action] of [
    ["Never frobnicate the cache.", "mustNot", "frobnicate the cache"],
    ["Do not reindex the tree.", "mustNot", "reindex the tree"],
    ["Don't reindex the tree.", "mustNot", "reindex the tree"],
    ["You must sanitize the input.", "must", "sanitize the input"],
    ["Always sanitize the input.", "must", "sanitize the input"],
    ["Never frobnicate in production.", "mustNot", "frobnicate in production"],
  ] as const) {
    const { clauses } = read(text);
    assert.deepEqual(clauses.map((c) => [c.norm, c.action]), [[norm, action]], text);
  }
  assert.equal(read("Always sanitize the input.").clauses[0].frequency, "always");
});

test("keeps abstaining on a bare imperative and on words that are not base verbs", () => {
  for (const text of [
    "Frobnicate the cache.",
    "Never production data.",
    "Never running tests.",
    "Never secrets in logs.",
    "Never carefully review the plan.",
    "Never be late.",
    "Never again review the plan.",
    "Always fresh checkouts.",
    "Never frobnicate.",
    "Never green builds.",
    "Always plain text output.",
    "Must user approval apply.",
    "Always prefer composition.",
    "Always prefer the cache.",
    "Do not need to frobnicate the cache.",
    "Do not forget to frobnicate the cache.",
    "Never frobnicate the cache or the index.",
  ]) assert.deepEqual(read(text).clauses, [], text);
});

test("reads the verbs added to the list as bare imperatives", () => {
  for (const verb of ["give", "report", "move", "fix", "distinguish", "duplicate"])
    assert.deepEqual(
      read(`${verb[0].toUpperCase()}${verb.slice(1)} the item.`).clauses.map((c) => [c.norm, c.action]),
      [["must", `${verb} the item`]],
    );
});

test("reports the reason of the half that abstains instead of ambiguous", () => {
  const { clauses, abstentions } = read("Frobnicate the cache and run the tests.");
  assert.deepEqual(clauses, []);
  assert.deepEqual(abstentions.map((a) => a.reason), ["unsupported"]);
  assert.deepEqual(read("Run the tests and the build.").abstentions.map((a) => a.reason), ["ambiguous"]);
});

test("keeps a negated list of alternatives as one prohibition", () => {
  const { clauses, abstentions } = read(`Never merge secrets or credentials.
Never copy SSH private keys or credentials into this repository.
Do not delete files, folders, or logs.
Avoid sending secrets or tokens.
You must not publish drafts or previews.`);
  assert.deepEqual(abstentions, []);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action]),
    [
      ["mustNot", "merge secrets or credentials"],
      ["mustNot", "copy SSH private keys or credentials into this repository"],
      ["mustNot", "delete files, folders, or logs"],
      ["mustNot", "send secrets or tokens"],
      ["mustNot", "publish drafts or previews"],
    ],
  );
});

test("abstains when an or list is a choice or the sentence qualifies the list", () => {
  const { clauses, abstentions } = read(`Use pnpm or npm.
Always merge drafts or previews.
Do not merge drafts and previews.
Do not merge or push drafts.
Do not merge drafts or push previews.
Never merge any drafts or previews.
Do not merge drafts or previews unless asked.
Do not merge drafts or not previews.
Do not merge drafts or else stop.
Never merge drafts or previews, logs.
Avoid sending secrets or publishing drafts.
Never merge drafts, or ask first.`);
  assert.deepEqual(clauses, []);
  assert.equal(abstentions.length, 12);
});

test("reads use X, not Y as one choice and still abstains on other commas", () => {
  const { clauses, abstentions } = read(`Use pnpm, not npm.
Use pnpm instead of npm.
Use pnpm rather than npm.
Use pnpm, not npm or yarn.
Use pnpm, not npm, to install.
Always use pnpm, not npm.
Use pnpm, not install npm.
Delete drafts, not publish previews.
Do not use pnpm, not npm.`);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action]),
    [
      ["must", "use pnpm, not npm"],
      ["must", "use pnpm instead of npm"],
      ["must", "use pnpm rather than npm"],
    ],
  );
  assert.equal(abstentions.length, 6);
});

for (const text of [
  "Do not use alpha or beta after finding the relevant dataset.",
  "Do not patch Pi or inspect provider payloads.",
  "Do not merge drafts or manually push previews.",
  "Never merge drafts or you will lose data.",
]) test(`leaves qualified or coordinated actions unresolved: ${text}`, () => {
  const { nodes } = compilePrompt({
    id: "guide#body",
    kind: "instructions",
    source: { path: "guide.md", line: 1, column: 1 },
    holes: 0,
    text,
  });
  assert.deepEqual(
    nodes.map((n) => n.kind),
    ["unresolved"],
  );
});

const gigaxity =
  "NEVER stop after gathering sources — ALWAYS call mcp__gigaxity-deep-research__synthesize. Do NOT freehand the synthesis in the subagent — the verifier is load-bearing.";

function compileText(text: string) {
  return compilePrompt({
    id: "guide#body",
    kind: "instructions",
    source: { path: "guide.md", line: 3, column: 1 },
    holes: 0,
    text,
  }).nodes.filter((n) => n.kind !== "excluded");
}

test("reads each command on either side of a dash on its own", () => {
  const nodes = compileText(gigaxity);
  assert.deepEqual(
    nodes.map((n) => [
      n.kind,
      gigaxity.slice(n.start, n.end),
      n.kind === "directive" ? [n.norm, n.action, n.frequency, n.temporal?.action] : undefined,
    ]),
    [
      [
        "directive",
        "NEVER stop after gathering sources",
        ["mustNot", "stop", undefined, "gathering sources"],
      ],
      [
        "directive",
        "ALWAYS call mcp__gigaxity-deep-research__synthesize.",
        ["must", "call mcp__gigaxity-deep-research__synthesize", "always", undefined],
      ],
      [
        "directive",
        "Do NOT freehand the synthesis in the subagent",
        ["mustNot", "freehand the synthesis in the subagent", undefined, undefined],
      ],
      ["unresolved", "the verifier is load-bearing.", undefined],
    ],
  );
  assert.deepEqual(
    nodes.map((n) => n.source.column),
    [1, 38, 91, 139],
  );
});

test("gives each side of a dash its own span and modality, also under emphasis", () => {
  for (const [text, spans] of [
    [
      "Never push to main — never delete branches.",
      ["Never push to main", "never delete branches."],
    ],
    [
      "**Never** push to main — **always** open a pull request.",
      ["Never** push to main", "always** open a pull request."],
    ],
    ["Always run tests – never skip lint.", ["Always run tests", "never skip lint."]],
    ["Please run tests — never skip lint.", ["Please run tests", "never skip lint."]],
  ] as const) {
    const { clauses, abstentions } = read(text);
    assert.deepEqual(abstentions, [], text);
    assert.deepEqual(
      clauses.map((c) => text.slice(c.source.column - 5, c.endColumn - 5)),
      spans,
    );
  }
  const { clauses } = read("Never push to main — always open a pull request.");
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action, c.frequency]),
    [
      ["mustNot", "push to main", undefined],
      ["must", "open a pull request", "always"],
    ],
  );
});

test("keeps a reason after a dash out of the rule before it", () => {
  for (const [text, action] of [
    ["Run the tests — they catch regressions.", "run the tests"],
    ["Never edit generated files — the build rewrites them.", "edit generated files"],
    ["Do not skip lint – it keeps the diff small", "skip lint"],
    ["Never skip step 1 — docs written from memory can't be trusted.", "skip step 1"],
  ]) {
    const { clauses, abstentions } = read(text);
    assert.deepEqual(
      clauses.map((c) => c.action),
      [action],
      text,
    );
    assert.deepEqual(
      abstentions.map((a) => [a.reason, text.slice(a.source.column - 5, a.endColumn - 5)]),
      [["unsupported", text.slice(text.search(/[—–]/) + 2)]],
      text,
    );
  }
});

test("leaves a dash alone when it could restrict the command before it", () => {
  for (const text of [
    "Run the tests — unless the user says otherwise.",
    "Run the tests — only in CI.",
    "Run the tests — before pushing.",
    "Never delete data — in production.",
    "Check the styles — Tailwind or plain CSS — and express every fix in them.",
    "If CI fails, run the tests — never skip them.",
    "When CI fails, never retry — always report the failure.",
    "Never push to main — always open a pull request unless asked.",
    "Never push to main — always open a pull request after review.",
    "Never push to main — it is protected — always open a pull request.",
    "Always run tests — never on production.",
    "Run tests — CI only.",
    "Run lint — always with the fix flag.",
    "Never push — must be reviewed first.",
  ]) {
    const { clauses, abstentions } = read(text);
    assert.deepEqual(clauses, [], text);
    assert.deepEqual(
      abstentions.map((a) => [a.source.column, a.endColumn]),
      [[5, 5 + text.length]],
      text,
    );
  }
});

test("never cuts a code span, quote, range, hyphenated word or link", () => {
  for (const text of [
    "Never edit `a — b` — always run tests.",
    'Never write "a — b" — always run tests.',
    "Run tests 3–5 times.",
    "Never push to a long-lived branch.",
    "Read https://example.com/a—b before editing.",
    "Run tests—always.",
    "Use an eased gradient (several stops — generate them with a tool).",
  ]) {
    const { clauses, abstentions } = read(text);
    assert.equal(clauses.length + abstentions.length, 1, text);
    const [span] = [...clauses, ...abstentions];
    assert.deepEqual([span.source.column, span.endColumn], [5, 5 + text.length], text);
  }
  assert.equal(read("Run tests 3–5 times.").clauses[0]?.action, "run tests 3–5 times");
});

test("leaves the second half unresolved when a leading condition may govern both", () => {
  const { clauses, abstentions } = read("If CI fails, run the tests; never skip lint.");
  assert.deepEqual(
    clauses.map((c) => [c.action, c.conditions.map((x) => x.atom)]),
    [["run the tests", ["CI fails"]]],
  );
  assert.deepEqual(
    abstentions.map((a) => a.reason),
    ["ambiguous"],
  );
  for (const text of [
    "On macOS, never install Neovim from the official release; use Homebrew.",
    "In production, run the tests; never skip lint.",
  ])
    assert.ok(
      read(text).abstentions.some((a) => a.source.column > 5 && a.reason === "ambiguous"),
      text,
    );
  const plain = read("Always run tests; never skip lint.");
  assert.deepEqual(
    plain.clauses.map((c) => [c.norm, c.action]),
    [
      ["must", "run tests"],
      ["mustNot", "skip lint"],
    ],
  );
});

test("cuts a reason after a dash in a list of prohibitions and leaves a second command unresolved", () => {
  const entry = {
    id: "guide#body",
    kind: "instructions" as const,
    source: { path: "guide.md", line: 8, column: 5 },
    holes: 0,
  };
  const reason = analyzeClauses(
    { ...entry, text: "edit generated files — the build rewrites them." },
    { prohibited: true },
  );
  assert.deepEqual(
    reason.clauses.map((c) => [c.norm, c.action]),
    [["mustNot", "edit generated files"]],
  );
  assert.deepEqual(
    reason.abstentions.map((a) => a.reason),
    ["unsupported"],
  );
  const two = analyzeClauses(
    { ...entry, text: "push to main — always open a pull request." },
    { prohibited: true },
  );
  assert.deepEqual(two.clauses, []);
  assert.deepEqual(
    two.abstentions.map((a) => [a.source.column, a.endColumn]),
    [[5, 5 + "push to main — always open a pull request.".length]],
  );
});
