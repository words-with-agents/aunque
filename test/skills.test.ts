import test from "node:test";
import assert from "node:assert/strict";
import { analyzeSkills } from "../src/skills.ts";

const skill = (name: string, body: string) => ({
  path: name + "/SKILL.md",
  text: `---\nname: ${name}\ndescription: Check a report\n---\n${body}`,
});

test("missing is a claim about a complete inventory, not the files we opened", () => {
  const file = skill("policy", "Read [rules](refs/secret.md).");
  const open = analyzeSkills([file]);
  assert.equal(open.references[0].status, "unchecked");
  assert.deepEqual(open.diagnostics, []);
  const present = analyzeSkills([file], { inventory: ["policy/refs/secret.md"], complete: true });
  assert.equal(present.references[0].status, "resolved");
  assert.equal(present.skills[0].unmeasured, 1);
  const closed = analyzeSkills([file], { complete: true });
  assert.equal(closed.references[0].status, "missing");
  assert.deepEqual(
    closed.diagnostics.map(({ code, source }) => [code, source.line, source.column]),
    [["skill.missing", 5, 14]],
  );
  assert.doesNotMatch(JSON.stringify(closed.diagnostics), /secret/);
});

test("cycles and shared references never multiply a skill's reachable bytes", () => {
  const a = skill(
    "a",
    "Read [one](doc%20x.md#part) and [two](./doc%20x.md#other).\nRead [again](doc%20x.md#part).",
  );
  const b = skill("b", "Read [a](../a/SKILL.md) and [extra](../extra.md).");
  const ref = { path: "a/doc x.md", text: "é [b](../b/SKILL.md) and [extra](../extra.md)." };
  const detached = { path: "not-linked.md", text: "[bad](not-found.md)" };
  const result = analyzeSkills([a, b, ref, detached], { complete: true, inventory: ["extra.md"] });
  assert.deepEqual(
    result.skills,
    [a, b].map((file, i) => ({
      path: file.path,
      initialBytes: Buffer.byteLength(file.text),
      referenceBytes: Buffer.byteLength(ref.text) + Buffer.byteLength((i ? a : b).text),
      unmeasured: 1,
    })),
  );
  assert.deepEqual(result.diagnostics.map((d) => d.code).sort(), ["skill.cycle", "skill.repeated"]);
  assert.deepEqual(
    result.references.find((r) => r.repeatedFrom)?.repeatedFrom,
    result.references[0].source,
  );
  assert.equal(result.diagnostics.find((d) => d.code === "skill.cycle")?.source.path, b.path);
});

test("excludes examples, quoted and code spans, ignores URLs and anchors, never reads a filesystem", () => {
  const file = skill(
    "review",
    [
      "`[fake](missing.md)` [site](https://example.test/x) [local](#intro)",
      "~~~sh",
      "[example](other.md)",
      "~~~",
      "> [quote](q.md)",
      "    [indented](x)",
      "## Examples",
      "[bad](fake.md)",
      "### Nested",
      "[still](no.md)",
      "## Instructions",
      'See [one](<my guide.md> "Title"), [two](a(b).md), [link](symbolic.md).',
      "Example: [don't](ignore.md)",
      "[external](../../escape.md) [absolute](/etc/hosts)",
      "![diagram](private.png)",
      String.raw`\[escaped](hidden)`,
    ].join("\r\n"),
  );
  const inventory = ["my guide.md", "a(b).md", "symbolic.md"].map((x) => "review/" + x);
  const result = analyzeSkills([file], { inventory, complete: true });
  assert.deepEqual(
    result.references.filter((r) => r.status === "resolved").map((r) => r.target),
    inventory,
  );
  assert.equal(result.references.filter((r) => r.status === "ignored").length, 4);
  assert.deepEqual(result.diagnostics, []);
  assert.equal(result.skills[0].unmeasured, 3);
  assert.equal(result.references.find((r) => r.target)?.source.line, 16);
});

test("inline code requires opening and closing backtick runs of equal length", () => {
  const file = skill(
    "review",
    [
      "Use `literal ``` [example](fake.md) text` and [guide](guide.md).",
      "Unmatched `` ticks leave [notes](notes.md) visible before another ``` run.",
    ].join("\n"),
  );
  const result = analyzeSkills([file], {
    inventory: ["review/guide.md", "review/notes.md"],
    complete: true,
  });
  assert.deepEqual(
    result.references.map(({ target, status, source }) => [target, status, source.line]),
    [
      ["review/guide.md", "resolved", 5],
      ["review/notes.md", "resolved", 6],
    ],
  );
  assert.deepEqual(result.diagnostics, []);
});

test("only skill-shaped mentions bind, collisions point to the call site", () => {
  const f = skill(
    "runner",
    "Use $check-doc and $review. $USER $42 `$review` ${HOME} $unset\nUse $review.\necho $review\nexport KEY=$review",
  );
  const inventory = ["tools/check-doc/SKILL.md", "local/check-doc/SKILL.md", "review/SKILL.md"];
  const result = analyzeSkills([f], { inventory, complete: true });
  assert.deepEqual(
    result.references.map((r) => [r.kind, r.status]),
    [
      ["mention", "ambiguous"],
      ["mention", "resolved"],
      ["mention", "resolved"],
    ],
  );
  assert.deepEqual(
    result.diagnostics.map((d) => [d.code, d.source.line, d.source.column]),
    [
      ["skill.ambiguous", 5, 5],
      ["skill.repeated", 6, 5],
    ],
  );
  assert.equal(result.skills[0].unmeasured, 1);
});

test("an inventory is lexical, so absent paths cannot be inferred from sibling files", () => {
  const file = skill("runner", "See [alias](alias/notes.md) and [bad](%zz.md).");
  const inventory = ["runner/alias", "runner/real/notes.md"];
  const result = analyzeSkills([file], { inventory, complete: true });
  assert.deepEqual(
    result.references.map((r) => r.status),
    ["missing", "unchecked"],
  );
  assert.throws(() => analyzeSkills([file, { ...file, path: "./runner/SKILL.md" }]), TypeError);
});

test("an explicit link to a heading on the same page is not a dependency", () => {
  const file = skill("release", "Read [intro](SKILL.md#intro) and [intro](./SKILL.md#intro).");
  const result = analyzeSkills([file], { complete: true });
  assert.deepEqual(
    result.references.map((r) => r.status),
    ["ignored", "ignored"],
  );
  assert.deepEqual(result.diagnostics, []);
});

test("a shared subgraph reports the same cycle just once", () => {
  const a = skill("a", "Use $b.");
  const b = skill("b", "Use $a.");
  const start = skill("start", "Use $a and $b.");
  const result = analyzeSkills([start, a, b]);
  assert.deepEqual(
    result.diagnostics.map((d) => d.code),
    ["skill.cycle"],
  );
  assert.equal(result.skills[0].referenceBytes, Buffer.byteLength(a.text + b.text));
});

test("repeated prose identifies a first copy across skills without quoting it", () => {
  const instruction =
    "Before changing any active release, confirm the owner, the rollout conditions and the review outcome.";
  const a = skill("a", "- " + instruction + "\n- " + instruction + "\nDo it.");
  const b = skill("b", "Do it.\r\n  1. " + instruction.replace("changing", "changing  "));
  const c = skill(
    "c",
    [
      "## " + instruction,
      "> " + instruction,
      "~~~",
      instruction,
      "~~~",
      "## Ejemplo",
      instruction,
      "## Use",
      "`" + instruction + "`",
      "Do it.",
    ].join("\n"),
  );
  c.text = c.text.replace("Check a report", instruction);
  const result = analyzeSkills([a, b, c]);
  assert.deepEqual(result.repetitions, [
    {
      source: { path: b.path, line: 6, column: 6 },
      repeatedFrom: { path: a.path, line: 5, column: 3 },
    },
  ]);
  assert.deepEqual(
    result.diagnostics.map((d) => [d.code, d.severity]),
    [["skill.repeatedLine", "warning"]],
  );
  assert.equal(result.references.length, 0);
  assert.doesNotMatch(JSON.stringify(result), /rollout/);
});

test("repeated prose preserves inline identifiers after a list marker", () => {
  const instruction =
    "before changing any active release so the team can confirm the owner, the rollout conditions and the review outcome.";
  const release = skill("release", `- \`pnpm release\` ${instruction}`);
  const deploy = skill("deploy", `- \`pnpm deploy\` ${instruction}`);
  const copy = skill("copy", `  1. \`pnpm release\` ${instruction}`);
  const result = analyzeSkills([release, deploy, copy]);
  assert.deepEqual(result.repetitions, [
    {
      source: { path: copy.path, line: 5, column: 6 },
      repeatedFrom: { path: release.path, line: 5, column: 3 },
    },
  ]);
});

test("links and inventory can spell the same directory with or without a trailing slash", () => {
  const file = skill(
    "render",
    "See [`styles/`](styles/) and [images](images). Read [doc](doc.md).",
  );
  const inventory = ["render/styles", "render/images/", "render/doc.md"];
  const full = analyzeSkills([file], { inventory, complete: true });
  assert.deepEqual(
    full.references.map((ref) => ref.target),
    ["render/styles", "render/images", "render/doc.md"],
  );
  assert.deepEqual(
    full.references.map((ref) => ref.status),
    ["resolved", "resolved", "resolved"],
  );
  assert.deepEqual(full.diagnostics, []);
  const partial = analyzeSkills([file], { inventory: inventory.slice(0, 1) });
  assert.deepEqual(
    partial.references.map((ref) => ref.status),
    ["resolved", "unchecked", "unchecked"],
  );
  const outside = analyzeSkills(
    [
      skill(
        "render",
        "[url](https://example.test/) [escape](../../) [up](../..) [absolute](/styles/)",
      ),
    ],
    { inventory, complete: true },
  );
  assert.deepEqual(
    outside.references.map((ref) => ref.status),
    ["ignored", "ignored", "ignored", "ignored"],
  );
});
