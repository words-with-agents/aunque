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

test("the CLI handles --help, -h, subcommand help, --version, and empty usage", () => {
  for (const args of [
    ["--help"],
    ["-h"],
    ["doctor", "--help"],
    ["doctor", "-h"],
    ["audit", "--help"],
    ["review", "--help"],
    ["compare", "--help"],
    ["turns", "--help"],
  ]) {
    const res = spawnSync(process.execPath, ["src/cli.ts", ...args], { encoding: "utf8" });
    assert.equal(res.status, 0, `${args.join(" ")}: ${res.stdout}${res.stderr}`);
    assert.match(res.stdout, /^aunque <files\.\.\.>/);
    assert.equal(res.stderr, "");
  }

  const versionRes = spawnSync(process.execPath, ["src/cli.ts", "--version"], { encoding: "utf8" });
  assert.equal(versionRes.status, 0, versionRes.stdout + versionRes.stderr);
  assert.match(versionRes.stdout.trim(), /^\d+\.\d+\.\d+/);
  assert.equal(versionRes.stderr, "");

  const emptyRes = spawnSync(process.execPath, ["src/cli.ts"], { encoding: "utf8" });
  assert.equal(emptyRes.status, 2);
  assert.match(emptyRes.stderr, /aunque/);
  assert.doesNotMatch(emptyRes.stderr, /prompts/);
});
