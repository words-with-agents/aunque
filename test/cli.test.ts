import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, writeFileSync, rmSync, symlinkSync } from "node:fs";
import { join, resolve } from "node:path";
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
});

test("the CLI without files gives a doctor command that works here", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "prompts-"));
  t.after(() => rmSync(dir, { recursive: true }));
  mkdirSync(join(dir, ".git"));
  mkdirSync(join(dir, "packages/app"), { recursive: true });
  const run = (cwd: string, ...args: string[]) =>
    spawnSync(process.execPath, [resolve("src/cli.ts"), ...args], { cwd, encoding: "utf8" });
  const bare = (cwd: string) => {
    const { status, stdout, stderr } = run(cwd);
    assert.equal(status, 2);
    assert.equal(stdout, "");
    return stderr;
  };
  /** Runs the command that the bare call prints, and returns the file it names. */
  const follow = (cwd: string) => {
    const args = /`npx aunque (doctor .+?)`/.exec(bare(cwd))![1]!.split(" ");
    const { status, stdout } = run(cwd, ...args);
    assert.equal(status, 0, stdout);
    assert.equal(JSON.parse(stdout).files, 1);
    return args[1];
  };

  assert.match(bare(dir), /^No readable AGENTS\.md or CLAUDE\.md here/);
  symlinkSync("missing.md", join(dir, "CLAUDE.md"));
  assert.match(bare(dir), /^No readable AGENTS\.md or CLAUDE\.md here/);

  rmSync(join(dir, "CLAUDE.md"));
  writeFileSync(join(dir, "CLAUDE.md"), "do not print this");
  mkdirSync(join(dir, "AGENTS.md"));
  assert.equal(follow(dir), "CLAUDE.md");
  rmSync(join(dir, "AGENTS.md"), { recursive: true });
  // Root reads any file, and Windows has no mode to set.
  if (process.getuid?.()) {
    writeFileSync(join(dir, "AGENTS.md"), "", { mode: 0 });
    assert.equal(follow(dir), "CLAUDE.md");
    rmSync(join(dir, "AGENTS.md"));
  }
  symlinkSync("CLAUDE.md", join(dir, "AGENTS.md"));
  assert.equal(follow(dir), "AGENTS.md");
  assert.equal(follow(join(dir, "packages/app")), join("../..", "AGENTS.md"));
  assert.doesNotMatch(bare(dir), /do not print this/);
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

test("the CLI wraps --help to 80 columns, accepts --json, and rejects bad top-level input", (t) => {
  const help = spawnSync(process.execPath, ["src/cli.ts", "--help"], { encoding: "utf8" });
  assert.equal(help.status, 0);
  const longest = Math.max(...help.stdout.split("\n").map((line) => line.length));
  assert.ok(longest <= 80, `help line exceeded 80 chars: ${longest}`);

  const dir = mkdtempSync(join(tmpdir(), "aunque-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const file = join(dir, "AGENTS.md");
  writeFileSync(file, "Review the report before publishing.\n");

  const withJson = spawnSync(process.execPath, ["src/cli.ts", "doctor", "--json", file], {
    encoding: "utf8",
  });
  assert.equal(withJson.status, 0, withJson.stdout + withJson.stderr);
  assert.equal(withJson.stderr, "");
  assert.equal(JSON.parse(withJson.stdout).files, 1);

  const badFlag = spawnSync(process.execPath, ["src/cli.ts", "--bogus-flag"], { encoding: "utf8" });
  assert.equal(badFlag.status, 2);
  assert.equal(badFlag.stdout, "");
  assert.match(badFlag.stderr, /Unknown option '--bogus-flag'\. Run `aunque --help`\./);

  const badFlagJson = spawnSync(process.execPath, ["src/cli.ts", "--bogus-flag", "--json"], {
    encoding: "utf8",
  });
  assert.equal(badFlagJson.status, 2);
  assert.equal(badFlagJson.stderr, "");
  assert.match(JSON.parse(badFlagJson.stdout).error.message, /Unknown option '--bogus-flag'/);

  const missing = spawnSync(process.execPath, ["src/cli.ts", join(dir, "missing.md")], {
    encoding: "utf8",
  });
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /Cannot read input file/);
  assert.deepEqual(JSON.parse(missing.stdout), { entries: 0, partial: 0, diagnostics: 0 });

  const missingJson = spawnSync(process.execPath, ["src/cli.ts", "--json", join(dir, "missing.md")], {
    encoding: "utf8",
  });
  assert.equal(missingJson.status, 2);
  assert.equal(missingJson.stderr, "");
  assert.equal(JSON.parse(missingJson.stdout).error.code, "input.invalid");
  assert.doesNotMatch(missingJson.stdout, /missing\.md/);

  const mixed = spawnSync(process.execPath, ["src/cli.ts", "--json", file, join(dir, "missing.md")], {
    encoding: "utf8",
  });
  assert.equal(mixed.status, 2);
  assert.equal(mixed.stderr, "");
  const report = JSON.parse(mixed.stdout);
  assert.equal(report.entries, 1);
  assert.equal(report.error.code, "input.invalid");
  assert.doesNotMatch(mixed.stdout, /missing\.md/);
});
