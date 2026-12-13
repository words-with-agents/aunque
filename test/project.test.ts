import assert from "node:assert/strict";
import test from "node:test";
import { doctor } from "../src/index.ts";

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
