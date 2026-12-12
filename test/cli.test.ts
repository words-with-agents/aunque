import { spawnSync } from "node:child_process";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import test from "node:test";
import assert from "node:assert/strict";
test("the CLI reports broken captures without quoting the input", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "prompts-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "tools.json");
  writeFileSync(file, '{"example":"do not print this"}');
  const { status, stdout, stderr } = spawnSync(process.execPath, ["src/cli.ts", file], {
    encoding: "utf8",
  });
  assert.equal(status, 1);
  assert.match(stderr, /tools.json:1:1/);
  assert.doesNotMatch(stdout + stderr, /do not print this/);
  assert.equal(JSON.parse(stdout).diagnostics, 1);
});
