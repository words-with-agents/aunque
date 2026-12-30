import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { text as readText } from "node:stream/consumers";
import test from "node:test";
import { auditRevision, compactPrompt, checkRewrite } from "../src/index.ts";

const before = `# Releases

Please always run the full test suite
before you tag a release. Never force
push to the main branch.

- Ask the security team before you rotate a signing key.
- Keep the changelog in Spanish.
`;
const after = `# Releases

- Run the full test suite before you tag a release. Never force push to the main branch.
- Keep the changelog in Spanish.
`;

test("lists a deleted sentence and ignores moved, joined and trimmed ones", () => {
  const missing = checkRewrite({ path: "a.md", text: before }, { path: "b.md", text: after });
  assert.deepEqual(
    missing.map(({ text, source }) => [text, source]),
    [
      [
        "Ask the security team before you rotate a signing key.",
        { path: "a.md", line: 7, column: 3 },
      ],
    ],
  );
  assert.deepEqual(checkRewrite({ path: "a.md", text: before }, { path: "a.md", text: before }), []);
});

test("locates sentences inside wrapped paragraphs and lines of code", () => {
  const text = "Read the guide.\nThen open the ticket and\nassign it. Close stale tickets weekly.\n\n```sh\npnpm run deploy\n```\n";
  const missing = checkRewrite({ path: "a", text }, { path: "b", text: "Nothing remains." });
  assert.deepEqual(
    missing.map(({ text, source, closest }) => [text, source.line, source.column, closest]),
    [
      ["Read the guide.", 1, 1, undefined],
      ["Then open the ticket and assign it.", 2, 1, undefined],
      ["Close stale tickets weekly.", 3, 12, undefined],
      ["pnpm run deploy", 6, 1, undefined],
    ],
  );
});

test("names the first of several equally similar passages", () => {
  const [{ closest }] = checkRewrite(
    { path: "a", text: "Usually run the tests." },
    { path: "b", text: "Send a report.\n\nRun the tests.\n\nRun the tests." },
  );
  assert.deepEqual(closest, { text: "Run the tests.", source: { path: "b", line: 3, column: 1 } });
});

test("breaks ties by passage order even when the second passage matches the first word", () => {
  const [warning] = checkRewrite(
    { path: "a", text: "Alpha beta." },
    { path: "b", text: "Beta gamma.\n\nAlpha delta." },
  );
  assert.equal(warning.closest?.text, "Beta gamma.");
});

test("weighs each term once and avoids pairwise set lookups", (t) => {
  const rules = (verb: string) =>
    Array.from({ length: 50 }, (_, i) => `- ${verb} file${i}.`).join("\n");
  const log = t.mock.method(Math, "log");
  const has = t.mock.method(Set.prototype, "has");
  const warnings = checkRewrite(
    { path: "a", text: rules("Usually open") },
    { path: "b", text: rules("Open") },
  );
  assert.deepEqual(
    warnings.map(({ kind, source, closest }) => [kind, source.line, closest?.source.line]),
    Array.from({ length: 50 }, (_, i) => ["qualifier", i + 1, i + 1]),
  );
  // "usually", "open", "usually open", and "file0" and "open file0" for each of the 50 files.
  assert.equal(log.mock.callCount(), 103);
  assert.equal(has.mock.callCount(), 0);
});

test("warns when the closest passage lost a qualifier or a condition or got stricter", () => {
  const kinds = (old: string, now: string) =>
    checkRewrite({ path: "a", text: old }, { path: "b", text: now }).map((w) => w.kind);
  assert.deepEqual(
    kinds("New metadata should usually use a backfill.", "New metadata should use a backfill."),
    ["qualifier"],
  );
  assert.deepEqual(
    kinds("Remove dead code unless the user asks to keep it.", "Remove dead code the user has."),
    ["condition"],
  );
  assert.deepEqual(
    kinds("Write comments when they help a reader.", "Write comments only when they help a reader."),
    ["force"],
  );
  assert.deepEqual(kinds("Do not edit generated files.", "Never edit generated files."), []);
});

test("compare warns about a lost sentence that the rule reader cannot parse", () => {
  const { diagnostics } = auditRevision(
    "Publish the draft.\nSpanish copy belongs to Marta.",
    "Publish the draft.",
  );
  const missing = diagnostics.filter((d) => d.code === "revision.missing");
  assert.deepEqual(
    missing.map((d) => [d.severity, d.source]),
    [["warning", { file: 1, line: 2, column: 1 }]],
  );
  assert.doesNotMatch(JSON.stringify(diagnostics), /Marta/);
});

test("compare keeps the warning of a sentence that follows a removed one on its line", () => {
  const { diagnostics } = auditRevision(
    "**Publish** the draft. New metadata should usually use a backfill.",
    "New metadata should use a backfill.",
  );
  assert.deepEqual(
    diagnostics
      .filter((d) => ["revision.removed", "revision.missing", "revision.force"].includes(d.code))
      .map((d) => [d.code, d.source.column]),
    [
      ["revision.removed", 3],
      ["revision.force", 24],
    ],
  );
});

const model = "stub";
function reader(reply: string) {
  return {
    models: { plan: model, classify: model, propose: model, challenge: model, escalate: model },
    maxCalls: 1,
    maxTokens: 100000,
    maxOutputTokens: 10000,
    countTokens: (text: string) => text.length,
    provide: async () => reply,
    consent: true as const,
  };
}

test("returns the suggested file with the passages to check", async () => {
  const source = { path: "AGENTS.md", text: before };
  const result = await compactPrompt(source, reader(JSON.stringify({ text: after })));
  assert.ok(result.status === "ok");
  assert.equal(result.text, after);
  assert.deepEqual(result.warnings.map((m) => m.source.line), [7]);
  for (const reply of ["Here is the file", '{"text":""}', '{"text":"Read.","note":"x"}'])
    assert.equal((await compactPrompt(source, reader(reply))).status, "failed");
  await assert.rejects(compactPrompt(source, { ...reader("{}"), consent: false as true }), TypeError);
});

test("the CLI prints the new file on stdout, the warnings on stderr and keeps the input", async (t) => {
  const replies = [JSON.stringify({ text: after }), "no"];
  const server = createServer((req, res) => {
    req.resume();
    res.end(
      JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: replies.shift() } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const dir = mkdtempSync(join(tmpdir(), "compact-"));
  t.after(() => {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  });
  const file = join(dir, "AGENTS.md");
  writeFileSync(file, before);
  const url = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  const local = ["--reader", "local", "--base-url", url, "--model", "stub", file];
  async function run(...args: string[]) {
    const child = spawn(process.execPath, ["src/cli.ts", "compact", ...args]);
    const status = new Promise((done) => child.on("close", done));
    const [stdout, stderr] = await Promise.all([readText(child.stdout), readText(child.stderr)]);
    return { status: await status, stdout, stderr };
  }
  const result = await run("--consent", ...local);
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.stdout, after);
  assert.match(result.stderr, /AGENTS\.md:7:3 may be missing: Ask the security team/);
  assert.match(result.stderr, /Passages to check: 1\./);
  assert.equal(readFileSync(file, "utf8"), before);
  // A failed reply and a missing --consent leave stdout, the new file, empty.
  for (const args of [["--consent", ...local], local]) {
    const failure = await run(...args);
    assert.equal(failure.status, 2);
    assert.equal(failure.stdout, "");
    assert.notEqual(failure.stderr, "");
  }
});
