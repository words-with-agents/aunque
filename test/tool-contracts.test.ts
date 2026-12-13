import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { doctor, scan } from "../src/index.ts";

const file = (data: unknown) => ({ path: "tools.json", text: JSON.stringify(data, null, 2) });
const read = { name: "read-doc", inputSchema: { type: "object" } };
const instructions =
  'Ask "why".\nUse `search-docs` first.\n- Posts and options (drafts): `list-posts`, `read-doc`.';

test("points at the unavailable actions in a filtered view, even after JSON escapes", () => {
  const input = file({ initialize: { instructions }, tools: [read] });
  input.text = input.text.replace("why", "\\u0077hy");
  const warnings = doctor([input]).diagnostics.filter((d) => d.code === "mcp.unavailableTool");
  const line = input.text.split("\n")[2];
  assert.deepEqual(
    warnings.map((w) => w.source),
    ["search-docs", "list-posts"].map((name) => ({
      file: 1,
      line: 3,
      column: line.indexOf(name) + 1,
    })),
  );
  assert.ok(warnings.every((w) => w.severity === "warning"));
  assert.doesNotMatch(JSON.stringify(warnings), /search-docs|list-posts|why/);
  const tools = [read, { name: "search-docs" }, { name: "list-posts" }];
  assert.deepEqual(scan([file({ initialize: { instructions }, tools })]).diagnostics, []);
  assert.deepEqual(
    scan([file({ initialize: { instructions }, tools: [read], nextCursor: "more" })]).diagnostics,
    [],
  );
});

test("skips conditional calls, examples, fields and quoted or fenced code", () => {
  const instructions = [
    "If enabled, call `lookup`.",
    "Use `get-comment` when available.",
    "Do not call `history`.",
    "Use `get-comment` as the field value.",
    "- Fields: `get-comment`.",
    "- Modes: `dry-run`.",
    "Example: use `search-docs` first.",
    "> Call `lookup`.",
    "<!-- Call `lookup`. -->",
    "~~~",
    "Call `lookup`.",
    "~~~",
    "If enabled:",
    "- Call `lookup`.",
    "## Examples",
    "Call `lookup`.",
  ].join("\n");
  assert.deepEqual(scan([file({ initialize: { instructions }, tools: [read] })]).diagnostics, []);
});

test("keeps wrapped conditions and negations within the optional branch", () => {
  for (const instruction of [
    "Call `get-file`\nonly if available.",
    "Do not\ncall `get-file`.",
    "## Optional\nCall `get-file`.",
    "## Optional actions\n### Files\n- Call `get-file`.",
    "Optional:\n- Call `get-file`.",
  ]) {
    const instructions = instruction + "\n## Required\nCall `read-file`\nfirst.";
    const input = file({ initialize: { instructions }, tools: [read] });
    const findings = scan([input]).diagnostics;
    assert.deepEqual(
      findings.map((d) => d.source.column),
      [input.text.split("\n")[2].indexOf("read-file") + 1],
      instruction,
    );
  }
});

test("scopes exclusions to the directive they qualify", () => {
  for (const [instructions, expected] of [
    ["Call `get-file` with the required parameters.", ["get-file"]],
    ["Call `get-file`. If it fails, stop.", ["get-file"]],
    ["Call `get-file`. Do not invoke `read-file`.", ["get-file"]],
    ["If enabled, call `get-file`. Invoke the tool `read-file`.", ["read-file"]],
    ["If enabled, call `get-file`. Invoke\n`read-file`.", ["read-file"]],
  ] as const) {
    const input = file({ initialize: { instructions }, tools: [read] });
    const raw = input.text.split("\n")[2];
    assert.deepEqual(
      scan([input]).diagnostics.map((finding) => finding.source.column),
      expected.map((name) => raw.indexOf(name) + 1),
      instructions,
    );
  }
});

test("stops a task list at the end of its actions", () => {
  for (const [instructions, expected] of [
    ["- **Docs**: `search-docs`. Files: `get-file`.", ["search-docs"]],
    ['- Docs: `read-doc`, `search-docs`. Mention "`get-file`" in the response.', ["search-docs"]],
    ['- Docs: `read-doc` and mention "`get-file`" in the response.', []],
  ] as const) {
    const input = file({ initialize: { instructions }, tools: [read] });
    assert.deepEqual(
      scan([input]).diagnostics.map((finding) => finding.source.column),
      expected.map((name) => input.text.split("\n")[2].indexOf(name) + 1),
      instructions,
    );
  }
});

const description =
  "Run a report.\n\nArgs:\n    limit: Maximum rows (default: 100)\n    offset: Skip rows (default: 0)\n\nReturns:\n    limit: Another value (default: 6)";
const report = (limit?: number | null) => ({
  name: "report",
  description,
  inputSchema: {
    properties: {
      limit: { default: limit },
      offset: { default: 0 },
      visible: { description: "Defaults to false.", default: true },
    },
  },
});

test("skips unsupported indentation without aborting argument checks", () => {
  const tool = {
    name: "report",
    description: "Args:\n\u00a0limit: Default: 100.\n    offset: Default: 10.",
    inputSchema: { properties: { limit: { default: 50 }, offset: { default: 0 } } },
  };
  const input = file({ tools: [tool] });
  assert.deepEqual(
    scan([input]).diagnostics.map((finding) => finding.source.column),
    [input.text.split("\n")[4].indexOf("10.") + 1],
  );
});

test("checks named arguments only with an explicit default and maps raw JSON-RPC offsets", () => {
  for (const limit of [10000, 100, null, undefined]) {
    const input = file({ jsonrpc: "2.0", result: { tools: [report(limit)] } });
    const findings = scan([input]).diagnostics;
    const tokens = findings.map(({ code, source, severity }) => {
      assert.equal(code, "mcp.defaultMismatch");
      assert.equal(severity, "warning");
      return input.text
        .split("\n")
        [source.line - 1].slice(source.column - 1)
        .match(/^\w+/)?.[0];
    });
    assert.deepEqual(tokens.sort(), limit === 10000 ? ["100", "false"] : ["false"]);
  }
});

test("ignores strings, incomplete literals, conditional defaults, examples and output fields", () => {
  const properties = {
    demo: { default: 2, description: "## Examples\nDefaults to 4." },
    size: { default: 2, description: "Defaults to 10 when offline." },
    wait: { default: 2, description: "Default: 10 ms" },
    enabled: { default: "true", description: "Default: false" },
    cost: { default: 2, description: "Default: 1,000" },
    retry: { default: 2, description: "~~~\nDefault: 10\n~~~" },
  };
  const input = file([
    { name: "save", inputSchema: { properties }, outputSchema: report().inputSchema },
  ]);
  assert.deepEqual(scan([input]).diagnostics, []);
});

test("checks complete default sentences and sibling arguments, not nested examples", () => {
  const tool = {
    name: "report",
    description: [
      "Run a report",
      "Args:",
      "    limit: Maximum rows (default: 100)",
      "        when offline.",
      "        Examples:",
      "            limit: Offline rows (default: 200)",
      "    offset: Skip rows (default: 2.5). If exact, use the supplied offset.",
      "    size: Page size.",
      "        Defaults to 75.",
    ].join("\n"),
    inputSchema: {
      properties: {
        limit: { default: 50, description: 'Ask "why". Maximum rows. Default: 125. Range: 1 to 200.' },
        offset: { default: 0 },
        size: { default: 25 },
      },
    },
  };
  const input = file({ tools: [tool] });
  input.text = input.text.replace("why", "\\u0077hy");
  const rawRows = input.text.split("\n");
  assert.deepEqual(
    scan([input]).diagnostics.map(({ code, source }) => {
      assert.equal(code, "mcp.defaultMismatch");
      return rawRows[source.line - 1].slice(source.column - 1).match(/^\d+(?:\.\d+)?/)?.[0];
    }).sort(),
    ["125", "2.5", "75"],
  );
});

test("the CLI warns without exposing arguments, names or defaults", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "prompts-"));
  t.after(() => rmSync(dir, { recursive: true }));
  const path = join(dir, "tools.json");
  writeFileSync(path, file({ initialize: { instructions }, tools: [report(993848)] }).text);
  const result = spawnSync(process.execPath, ["src/cli.ts", "doctor", path], { encoding: "utf8" });
  assert.equal(result.status, 0);
  assert.match(result.stdout, /mcp.unavailableTool/);
  assert.match(result.stdout, /mcp.defaultMismatch/);
  assert.doesNotMatch(result.stdout + result.stderr, /993848|search-docs|list-posts|Maximum rows/);
});
