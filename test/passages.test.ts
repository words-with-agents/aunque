import assert from "node:assert/strict";
import test from "node:test";
import { compilePassages, readInstructionTables, scan, type Entry } from "../src/index.ts";

const entry = (text: string): Entry => ({
  text,
  id: "guide#body",
  kind: "instructions",
  source: { path: "guide.md", line: 8, column: 3 },
  holes: 0,
});

test("separates the action, object identity, maximum and unit from a cited prohibition", () => {
  const lead = "Save 🧪. ";
  const sentence = "Let them finish and do not open the same file twice for one session.";
  const text = lead + sentence;
  assert.deepEqual(compilePassages(entry(text), { scope: "review", rank: 4 }), [
    {
      kind: "limit",
      action: "open",
      object: "file",
      identity: "same",
      maximum: 1,
      per: "session",
      source: { path: "guide.md", line: 8, column: 3 + lead.length },
      start: lead.length,
      end: text.length,
      scope: "review",
      rank: 4,
    },
  ]);
});

test("keeps the identity and number required in each named pass", () => {
  const [cap, twice, separate, repeated] = compilePassages(
    entry(
      [
        "Load Ada at most once per pass.",
        "Load Ada twice in pass A.",
        "Load Ada once in pass A and once in pass B.",
        "Load Ada once in pass A and once in pass A.",
      ].join("\r\n"),
    ),
  );
  assert.ok(cap.kind === "limit");
  assert.deepEqual(
    [cap.action, cap.identity, cap.object, cap.maximum, cap.per],
    ["load", "named", "Ada", 1, "pass"],
  );
  for (const rule of [twice, separate, repeated]) {
    assert.ok(rule.kind === "occurrences");
    assert.deepEqual(
      [rule.action, rule.object, rule.per, rule.rank, rule.scope],
      ["load", "Ada", "pass", 0, "guide#body"],
    );
    assert.deepEqual(
      rule.counts,
      rule === separate
        ? [
            { id: "A", count: 1 },
            { id: "B", count: 1 },
          ]
        : [{ id: "A", count: 2 }],
    );
  }
});

test("supports a shared identity without guessing what counts as a pass", () => {
  for (const line of [
    "Do not read the same file twice per task.",
    "Read the same file at most once per task.",
  ]) {
    const [cap] = compilePassages(entry(line));
    assert.ok(cap.kind === "limit");
    assert.deepEqual(
      [cap.action, cap.identity, cap.object, cap.maximum, cap.per],
      ["read", "same", "file", 1, "task"],
    );
  }
});

test("preserves the first event's condition and the explicit restriction on the second", () => {
  const lead = "Review routes:\r\n- ";
  const sentence =
    "Editorial review: Ada runs before publishing when feedback matters, and again on the final copy, never on a draft.";
  const text = lead + sentence;
  const [rule] = compilePassages(entry(text));
  assert.ok(rule.kind === "repeat");
  assert.equal(rule.actor, "Ada");
  assert.equal(rule.before, "publishing");
  assert.equal(rule.condition, "feedback matters");
  assert.equal(rule.after, "the final copy");
  assert.equal(rule.forbidden, "a draft");
  assert.equal(text.slice(rule.start, rule.end), sentence);
  assert.deepEqual(rule.source, { path: "guide.md", line: 9, column: 3 });
});

test("distinguishes the required finish from the prerequisite to advance", () => {
  const [first, second] = compilePassages(
    entry(
      "Finish the requested phase, and advance to the next only when the editor requested all phases, since deciding when to ship is their job.\nProceed to the next phase only when approved.",
    ),
  );
  assert.ok(first.kind === "advance" && second.kind === "advance");
  assert.equal(first.finish, "requested");
  assert.equal(first.condition, "the editor requested all phases");
  assert.equal(second.finish, undefined);
  assert.equal(second.condition, "approved");
});

test("reads only matching literal command pairs as a user initiation restriction", () => {
  const text =
    "`preview` starts only when the user types `/preview`, so the assistant cannot start it.";
  const [rule] = compilePassages(entry(text));
  assert.ok(rule.kind === "exclusive");
  assert.deepEqual([rule.actor, rule.action, rule.object], ["user", "start", "preview"]);
  assert.equal(text.slice(rule.start, rule.end), text.split(", so ")[0]);
  assert.deepEqual(compilePassages(entry(text.replace("/preview", "/publish"))), []);
  for (const extra of [" unless invited", " if ready", " except in review"])
    assert.deepEqual(compilePassages(entry(text.slice(0, -1) + extra + ".")), []);
  for (const reason of ["`{{reason}}`", "`${reason}`"])
    assert.deepEqual(compilePassages(entry(`${text.split(", so ")[0]}, so ${reason}.`)), []);
});

test("does not detach recurring actions from dependent list content", () => {
  const text = "- Ada runs before publishing and again on release.";
  for (const tail of ["  Only for signed copies.", "  - Only for signed copies."])
    assert.deepEqual(compilePassages(entry(`${text}\n${tail}`)), []);
});

test("abstains on unsupported conditions, contextual rules and examples", () => {
  const ban = "Never run the same check twice per build.";
  for (const text of [
    "> " + ban,
    '"' + ban + '"',
    "`" + ban + "`",
    "~~~\n" + ban + "\n~~~",
    "Examples\n---\n" + ban,
    "# Examples\n- " + ban,
    "If approved:\n- " + ban,
    "<!-- " + ban + " -->",
    "Let them finish if ready and do not run the same check twice per session.",
    "Load Ada twice in pass A unless paused.",
    "Load Ada once in pass A and once in task B.",
    "Load Ada once in pass {{source}}.",
    "Proceed to the next phase only when approved and signed.",
    "Proceed to the next phase only when not blocked.",
    "Proceed to the next phase only when approved, since records matter unless exempt.",
    "Finish the phase we dislike and advance to the next only when approved.",
    "Proceed to the next phase only when approved, since records matter only when complete.",
    "If ready: Ada runs before printing and again on publication.",
    "Ada runs before printing when ready or signed, and again on publication.",
    "Ada runs before printing and again on publication unless blocked.",
    "Do not load the same helper twice per pass?",
    "`preview` starts only when the user types `/preview`, except on release days.",
    "`preview` starts only when the user types `/preview`, unless testing.",
  ])
    assert.deepEqual(compilePassages(entry(text)), [], text);
  assert.deepEqual(compilePassages({ ...entry(ban), holes: 1 }), []);
  assert.deepEqual(
    compilePassages({ ...entry(ban), branches: [{ source: entry(ban).source, when: true }] }),
    [],
  );
  assert.throws(() => compilePassages(entry(ban), { rank: -1 }), RangeError);
});

test("excludes labelled example paragraphs and lists until rules resume", () => {
  const example = "Load Ada twice in pass A.";
  const rule = "Load Ada once in pass B.";
  for (const body of [example, "- " + example, "\n- " + example + "\n- " + example]) {
    const text = "For example:\n" + body + "\n## Rules\n" + rule;
    assert.deepEqual(
      compilePassages(entry(text)).map((r) => text.slice(r.start, r.end)),
      [rule],
    );
  }
});

test("cites the skill body but never a decoded description without a source map", () => {
  const rule = "Load Ada twice in pass A.";
  const table = "Condition | Required action\n--- | ---\nApproved | Publish.";
  const body = rule + "\n\n" + table;
  for (const description of [
    '"' + rule + '"',
    ">\n  " + rule,
    "|\n  " + body.replaceAll("\n", "\n  "),
  ]) {
    const text = "---\nname: demo\ndescription: " + description + "\n---\n" + body;
    const [meta, content] = scan([{ path: "SKILL.md", text }]).entries;
    assert.deepEqual(compilePassages(meta), []);
    assert.deepEqual(readInstructionTables(meta), []);
    assert.equal(compilePassages(content).length, 1);
    assert.equal(readInstructionTables(content).length, 1);
  }
});
