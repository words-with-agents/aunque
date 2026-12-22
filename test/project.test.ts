import assert from "node:assert/strict";
import test from "node:test";
import { compilePrompt, doctor, scan } from "../src/index.ts";

const manifest = { path: "package.json", text: '{"packageManager":"pnpm@12.1.0"}' };
const file = (text: string, path = "CONTRIBUTING.md") => ({ path, text });

test("compare explicit requirements against the adjacent major, ignoring ranges", () => {
  const d = doctor([
    file("## Setup\n\nLocal development requires pnpm v11 and Node v24."),
    manifest,
  ]);
  const warning = d.diagnostics.find((d) => d.code === "guide.packageManager");
  assert.deepEqual(warning?.source, { file: 1, line: 3, column: 28 });
  assert.equal(warning?.related?.file, 2);
  for (const s of [
    "pnpm v12",
    "pnpm v11 or newer",
    "pnpm v11+",
    "pnpm v11.0 or v12",
    "pnpm v11 on Linux",
  ]) {
    assert.equal(
      doctor([file("Development requires " + s + "."), manifest]).diagnostics.filter(
        (d) => d.code === "guide.packageManager",
      ).length,
      0,
      s,
    );
  }
});

test("project mode compares neighboring guides but isolates unrelated scopes", () => {
  const files = [
    file("Publish."),
    file("Do not publish.", "AGENTS.md"),
    file("Publish.", "client/AGENTS.md"),
    file("Publish.", "other.md"),
  ];
  assert.equal(doctor(files).logic.pairs, 0);
  const r = doctor(files, { project: true });
  assert.equal(r.logic.pairs, 1);
  assert.equal(r.logic.crossFilePairs, 1);
  assert.equal(r.logic.conflicts, 1);
  assert.equal(r.logic.warning, undefined);
  assert.match(doctor(files).logic.warning!, /no pair/i);
  assert.equal(
    doctor(files, { project: true, configure: (e) => ({ scope: e.id }) }).logic.pairs,
    0,
  );
});

test("project mode keeps prohibitions when binding pronouns and splitting guide sections", () => {
  for (const text of [
    "## Do Not\n- Publish the report unless asked to publish it.",
    "# Do Not\n## Release shortcuts\n- Publish the report.",
  ]) {
    const files = [file(text, "AGENTS.md"), file("Publish the report.")];
    const result = doctor(files, { project: true });
    assert.equal(result.logic.conflicts, 1);
    const conflict = result.diagnostics.find((diagnostic) => diagnostic.code === "logic.conflict");
    assert.ok(conflict);
    assert.deepEqual([conflict.source, conflict.related].find((location) => location?.file === 1), {
      file: 1, line: text.split("\n").length, column: 3,
    });
  }
});

test("split guide entries preserve the outer heading citation and close it at its own level", () => {
  const text = "# Do Not\n## Shortcuts\n- Publish.\n## Sync\n- Push.\n# Release\n## Steps\n- Publish.\n## Do Not\n- Push.\n## Next\n- Push.";
  const { entries } = scan([file(text, "AGENTS.md")]);
  const rules = entries.flatMap((entry) => compilePrompt(entry).nodes.filter((node) => node.kind === "directive"));
  assert.deepEqual(rules.map(({ norm, source, guardSource }) => [norm, source.line, guardSource?.line]), [
    ["mustNot", 3, 1], ["mustNot", 5, 1], ["must", 8, undefined],
    ["mustNot", 10, 9], ["must", 12, undefined],
  ]);
  assert.deepEqual(rules[0].guardSource, { path: "AGENTS.md", line: 1, column: 3 });
});

test("check literal script paths only with an explicit complete file list", () => {
  const files = [
    file("1. `cd examples/demo`\n1. Try `pnpm tsx src/sample.ts`"),
    file("~~~sh\ncd examples/demo\npnpm tsx src/real.ts # run\n~~~", "AGENTS.md"),
  ];
  const inventory = ["examples/demo/src/real.ts"];
  assert.equal(
    doctor(files, { inventory }).diagnostics.some((d) => d.code === "guide.missingScript"),
    false,
  );
  const d = doctor(files, { inventory, complete: true }).diagnostics.filter(
    (d) => d.code === "guide.missingScript",
  );
  assert.deepEqual(
    d.map((d) => d.source),
    [{ file: 1, line: 2, column: 18 }],
  );
  assert.doesNotMatch(JSON.stringify(d), /sample|demo/);
  assert.equal(
    doctor([file("Run `node src/file.js`.")], {
      inventory: ["src/file.js"],
      complete: true,
    }).diagnostics.some((d) => d.code === "guide.missingScript"),
    false,
  );
});

test("script checks skip comments, negations, dynamic directories and other languages", () => {
  const text = [
    "<!-- Run `node hidden.js` -->",
    "Never run `node legacy.js`.",
    "~~~bash",
    "cd $EXAMPLE",
    "node main.js",
    "~~~",
    "~~~ts",
    "node sample.js",
    "~~~",
    "~~~bash",
    "cd examples",
    "",
    "node real.js",
    "~~~",
    "Try `node absent.js`.",
  ].join("\n");
  const files = [file(text)];
  assert.throws(() => doctor(files, { complete: true }), TypeError);
  const result = doctor(files, { complete: true, inventory: ["examples/real.js"] });
  assert.deepEqual(
    result.diagnostics.filter((d) => d.code === "guide.missingScript").map((d) => d.source.line),
    [15],
  );
});

test("script paths may leave a guide directory but not the relative inventory root", () => {
  const nested = file("```sh\ncd ../examples\nnode demo.js\n```\n```sh\ncd ../..\nnode outside.js\n```", "docs/CONTRIBUTING.md");
  const missing = (inventory: string[]) => doctor([nested], { complete: true, inventory })
    .diagnostics.filter((diagnostic) => diagnostic.code === "guide.missingScript")
    .map((diagnostic) => diagnostic.source.line);
  assert.deepEqual(missing([]), [3]);
  assert.deepEqual(missing(["examples/demo.js"]), []);
});

test("inline cd only affects script invocations on the same line", () => {
  const guide = file("- Run `cd examples` and `node demo.js`.\n- From the root, run `node release.js`.");
  const { diagnostics } = doctor([guide], { complete: true, inventory: ["examples/demo.js", "release.js"] });
  assert.equal(diagnostics.some((diagnostic) => diagnostic.code === "guide.missingScript"), false);
});

const missingScripts = (files: { path: string; text: string }[], inventory: string[] = []) =>
  doctor(files, { complete: true, inventory })
    .diagnostics.filter((diagnostic) => diagnostic.code === "guide.missingScript")
    .map(({ source }) => [source.file, source.line, source.column]);

test("a cd inside one code block does not carry into the next block", () => {
  const guide = file("```sh\ncd examples\nnode demo.js\n```\n```sh\nnode release.js\n```");
  assert.deepEqual(missingScripts([guide], ["examples/demo.js", "release.js"]), []);
  assert.deepEqual(missingScripts([guide], ["examples/demo.js", "examples/release.js"]), [[1, 6, 6]]);
});

test("a missing script is reported when a shell comment follows the command", () => {
  const guide = file("```sh\nnode scripts/absent.js # builds the fixtures\n```");
  assert.deepEqual(missingScripts([guide]), [[1, 2, 6]]);
  assert.deepEqual(missingScripts([guide], ["scripts/absent.js"]), []);
});

test("each repeat of a missing command on one line is cited at its own column", () => {
  const guide = file("Run `node a.js`, wait, then run `node a.js` again.");
  assert.deepEqual(missingScripts([guide]), [[1, 1, 11], [1, 1, 39]]);
});

test("script checks read project guides only, in any directory", () => {
  const text = "Run `node absent.js`.";
  assert.deepEqual(missingScripts([file(text, "docs/notes.md"), file(text, "README.md")]), []);
  assert.deepEqual(missingScripts([file(text, "docs/notes.md"), file(text, "packages/app/AGENTS.md")]), [[2, 1, 11]]);
  assert.deepEqual(
    missingScripts([file(text, "packages/app/CLAUDE.md")], ["packages/app/absent.js"]),
    [],
  );
});
