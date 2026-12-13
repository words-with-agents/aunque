import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { doctor, scan } from "../src/index.ts";

const manifest = {
  path: "private_marker/package.json",
  text: '{\n  "packageManager": "pnpm@12.0.1+sha512.abcdef"\n}',
};
const guide = {
  path: "private_marker/CLAUDE.md",
  text: "## Project Overview\r\n- **Package Manager:** pnpm 10.15.0",
};
const code = "guide.packageManager";

test("locates conflicting pins in both inputs regardless of argument order", () => {
  const result = doctor([guide, manifest]);
  assert.equal(result.entries, 1);
  const warning = result.diagnostics.find((d) => d.code === code);
  assert.equal(warning?.severity, "warning");
  assert.deepEqual(warning.source, { file: 1, line: 2, column: 24 });
  assert.deepEqual(warning.related, { file: 2, line: 2, column: 22 });
  assert.doesNotMatch(JSON.stringify(result), /private_marker|10\.15\.0|12\.0\.1|abcdef/);
  const other = { path: "private_marker/AGENTS.md", text: "- **pnpm v10.14.0** (package manager)" };
  assert.deepEqual(
    scan([manifest, other]).diagnostics.map((d) => d.code),
    [code],
  );
  assert.deepEqual(
    scan([manifest, { ...other, text: other.text.replace("10.14.0", "12.0.1") }]).diagnostics,
    [],
  );
});

test("Doctor CLI returns a warning without exposing manifest values or paths", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "private_marker-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const files = [manifest, guide].map(({ path, text }) => {
    const file = join(dir, path.split("/")[1]);
    writeFileSync(file, text);
    return file;
  });
  const result = spawnSync(process.execPath, ["src/cli.ts", "doctor", ...files], {
    encoding: "utf8",
  });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /guide\.packageManager/);
  assert.doesNotMatch(result.stdout + result.stderr, /private_marker|10\.15\.0|12\.0\.1|abcdef/);
});

test("keeps projects separate and preserves MCP capture handling", () => {
  const local = { path: "other/AGENTS.md", text: "Use `yarn@2.0.0`." };
  const sibling = { path: "./other/package.json", text: '{"packageManager":"yarn@3.0.0"}' };
  const capture = {
    path: ".agents/package.json",
    text: '{"tools":[{"name":"list","description":"List records.","inputSchema":{"type":"object"}}]}',
  };
  const result = scan([local, manifest, sibling, capture]);
  assert.equal(result.entries.filter((e) => e.kind === "mcp").length, 1);
  for (const path of [".agents/captures/package.json", "project\\.agents\\captures\\package.json"]) {
    const entries = scan([{ ...capture, path }]).entries;
    assert.equal(entries.filter((e) => e.kind === "mcp").length, 1, path);
  }
  assert.deepEqual(
    result.diagnostics.map((d) => [d.code, d.related?.path]),
    [[code, sibling.path]],
  );
  assert.deepEqual(scan([local, manifest]).diagnostics, []);
  assert.equal(scan([{ path: "tools.json", text: "{}" }]).diagnostics[0].code, "mcp.capture");
});

test("keeps example and platform pins scoped until the next peer heading", () => {
  for (const heading of [
    "## Usage examples",
    "## On Windows",
    "## macOS setup",
    "Usage Examples\r\n--------------",
    "Windows Only\n============",
  ]) {
    const text = `${heading}\n- Package manager: npm 9.0.0\n\n### Setup\n- Package manager: npm 9.0.0\n\n# Project defaults\n- Package manager: npm 9.0.0`;
    const warnings = scan([manifest, { ...guide, text }]).diagnostics;
    assert.deepEqual(
      warnings.map((d) => [d.code, d.source.line]),
      [[code, text.split("\n").length]],
      heading,
    );
  }
});

test("checks an explicit Bun package-manager claim but not an ambiguous runtime claim", () => {
  assert.deepEqual(
    scan([manifest, { ...guide, text: "Use Bun 1.2.3 (package manager)." }]).diagnostics.map((d) => d.code),
    [code],
  );
  assert.deepEqual(scan([manifest, { ...guide, text: "Use Bun 1.2.3." }]).diagnostics, []);
});

test("abstains from ranges, scoped instructions, examples and ambiguous manifests", () => {
  for (const text of [
    "Package manager: pnpm >=10.0.0",
    "## For the desktop workspace\n### Setup\nUse pnpm 1.0.0.",
    "Use Bun 1.0.0.",
    "Use pnpm 1.0.0\nonly on older machines.",
    "Run this example:\n- Use pnpm 1.0.0.",
    "Example:\n- Use pnpm 1.0.0.",
    "## Versions\n- Do not use yarn 4.0.0.",
    "Use pnpm 10.0.0 or later.",
    "Never use npm 1.0.0.",
    "Use yarn 1.0.0 in the client.",
    "If publishing, use npm 1.0.0.",
    "## When publishing\n- Use npm 1.0.0.",
    "If publishing:\n- Use npm 1.0.0.",
    "## Examples\n- Package manager: pnpm 1.0.0",
    "> Use npm 1.0.0.",
    "~~~sh\nUse npm 1.0.0.\n~~~",
    "<!--\nUse npm 1.0.0.\n-->",
    "Package manager: pnpm 12.0.1",
  ])
    assert.deepEqual(scan([manifest, { ...guide, text }]).diagnostics, [], text);
  for (const text of [
    "{",
    "{}",
    '{"packageManager":"npm@latest"}',
    '{"packageManager":"npm@1.2.3","packageManager":"yarn@1.2.3"}',
  ])
    assert.deepEqual(scan([guide, { ...manifest, text }]).diagnostics, [], text);
});
