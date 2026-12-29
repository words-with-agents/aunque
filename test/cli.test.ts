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

for (const [args, message] of [
  [["review", "--reader", "codex", "--consent"], "review needs at least one file"],
  [["review", "--reader", "codex", "a.md"], "Add --consent"],
  [["review", "--consent", "a.md"], "Add --reader"],
  [
    ["compact", "--reader", "local", "--consent", "README.md"],
    "needs --base-url <url> and --model",
  ],
  [["compare", "a.md"], "compare takes two files"],
  [["audit", "missing.md"], "One of the files you named does not exist."],
  [["audit", "--private/client.md"], "Put -- before a filename"],
  [["compact", "--private/client.md"], "Put -- before a filename"],
  [["compact", "--model"], "--model <value>"],
  [["audit", "--nope", "a.md"], "Unknown option '--nope'"],
  [["compact", "--model", "--consent"], "argument is ambiguous. Run `aunque --help`."],
] as const) {
  test(`the CLI says what is wrong with ${args.join(" ")}`, () => {
    const res = spawnSync(process.execPath, ["src/cli.ts", ...args], { encoding: "utf8" });
    assert.equal(res.status, 2);
    assert.doesNotMatch(res.stdout + res.stderr, /private|client\.md|missing\.md/);
    assert.ok((res.stdout + res.stderr).includes(message), res.stdout + res.stderr);
  });
}

test("scan and audit count each path once, even when two files have the same rules", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "aunque-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const files = [join(dir, "AGENTS.md"), join(dir, "CLAUDE.md")];
  for (const file of files) writeFileSync(file, "## If approved\n- Review the report.");
  for (const args of [[], ["audit"]]) {
    const run = (...paths: string[]) =>
      spawnSync(process.execPath, ["src/cli.ts", ...args, ...paths], { encoding: "utf8" });
    const once = run(...files);
    assert.equal(once.status, 0, once.stdout + once.stderr);
    assert.equal(JSON.parse(once.stdout).entries, 2);
    const repeated = run(...files, files[0], `${dir}/./AGENTS.md`);
    assert.equal(repeated.status, once.status);
    assert.equal(repeated.stdout, once.stdout);
    assert.equal(repeated.stderr, once.stderr);
  }
});

test("doctor rejects repeated inputs before opening a file", () => {
  const res = spawnSync(process.execPath, ["src/cli.ts", "doctor", "absent.md", "absent.md"], {
    encoding: "utf8",
  });
  assert.equal(res.status, 2);
  assert.match(JSON.parse(res.stdout).error.message, /Supply each file once/);
});

for (const args of [["doctor"], ["review", "--reader", "codex", "--consent"]]) {
  test(`${args[0]} rejects equivalent paths before opening either file`, () => {
    const res = spawnSync(process.execPath, ["src/cli.ts", ...args, "absent.md", "./absent.md"], {
      encoding: "utf8",
    });
    assert.equal(res.status, 2);
    assert.match(JSON.parse(res.stdout).error.message, /Supply each file once/);
  });
}

test("audit rejects a report path shared by stdin and a literal dash file", () => {
  const res = spawnSync(process.execPath, ["src/cli.ts", "audit", "-", "./-"], {
    encoding: "utf8",
    input: "Review the report.",
  });
  assert.equal(res.status, 2);
  assert.match(JSON.parse(res.stdout).error.message, /share a report path/);
});
