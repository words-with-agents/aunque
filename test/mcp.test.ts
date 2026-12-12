import test from "node:test";
import assert from "node:assert/strict";
import { scan } from "../src/index.ts";
const tool = {
  name: "read",
  description: "Read an item",
  inputSchema: {
    type: "object",
    properties: { id: { type: "string", description: "Item number" } },
  },
};
const doc = "# Library\n## read\nRead an item.\n### Inputs\n- `id` Item number";
const glossary =
  "# Glossary\n\n## item\nWhat: A record.\nAvoid:\n- thing\nGood:\n- An item\nBad:\n- A thing\n";
function run(text = doc, json = JSON.stringify({ tools: [tool] })) {
  return scan([
    { path: ".agents/mcp.md", text },
    { path: "tools.json", text: json },
    { path: ".agents/glossary.md", text: glossary },
  ]);
}
test("checks named sections against captures, including negative controls", () => {
  assert.deepEqual(run().diagnostics, []);
  assert.deepEqual(
    run(doc.replace("read", "get")).diagnostics.map((d) => d.code),
    ["mcp.unknownTool", "mcp.missingTool"],
  );
  assert.deepEqual(
    run(doc, JSON.stringify([{ ...tool, name: "get" }])).diagnostics.map((d) => d.code),
    ["mcp.unknownTool", "mcp.missingTool"],
  );
  assert.deepEqual(
    run(doc.replace("id", "key")).diagnostics.map((d) => d.code),
    ["mcp.unknownInput", "mcp.missingInput"],
  );
  assert.equal(run(doc + "\n- `id` Copy").diagnostics[0].source.line, 6);
  assert.equal(
    run(doc, JSON.stringify([{ ...tool, inputSchema: { $ref: "#/$defs/thing" } }])).diagnostics[0]
      .code,
    "mcp.reference",
  );
  assert.match(run(doc.replace("an item", "a thing")).diagnostics[0].code, /^glossary\./);
});
test("raw json-rpc captures and escaped property names keep source locations and ignore defaults", () => {
  const text = JSON.stringify(
    {
      jsonrpc: "2.0",
      result: {
        tools: [
          {
            name: "read",
            inputSchema: {
              properties: {
                "a/b~c": { anyOf: [{ description: "Here", default: { description: "Skip" } }] },
              },
            },
          },
        ],
      },
    },
    null,
    2,
  );
  const { entries, diagnostics } = scan([{ path: "result.json", text }]);
  assert.deepEqual(diagnostics, []);
  assert.equal(entries.length, 1);
  assert.equal(entries[0].source.line, text.slice(0, text.indexOf("Here")).split("\n").length);
  assert.match(entries[0].id, /a~1b~0c\/anyOf\/0\/description$/);
});

test("the tool and its fields have separate Markdown entries", () => {
  assert.deepEqual(
    run()
      .entries.filter((e) => e.kind === "mcp-doc")
      .map((e) => [e.id, e.text]),
    [
      [".agents/mcp.md#read", "Read an item."],
      [".agents/mcp.md#read/id", "Item number"],
    ],
  );
});
