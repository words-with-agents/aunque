import { test } from "node:test";
import assert from "node:assert/strict";
import { scan } from "../src/index.ts";

test("keeps every schema field behind chained descriptions with its own conditional path", () => {
  const text = `defineMcpTool({
  inputSchema: z.object({
    id: z.string().describe(short ? prompt\`Id\` : "Reference number"),
    region: v.pipe(v.string(), v.description("Region")),
    detail: z.object({
      code: z.string().describe("Code")
    }).describe("Details")
  }).describe("Record").describe(deep ? "Full" : "Brief")
})`;
  const { entries, diagnostics } = scan([{ path: "schema.ts", text }]);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    entries
      .toSorted((a, b) => a.text.localeCompare(b.text))
      .map(({ kind, text, source, branches }) => [
        kind,
        text,
        source.line,
        branches?.map(({ when, source }) => [when, source.line]),
      ]),
    [
      ["field", "Brief", 8, [[false, 8]]],
      ["field", "Code", 6, undefined],
      ["field", "Details", 7, undefined],
      ["field", "Full", 8, [[true, 8]]],
      ["field", "Id", 3, [[true, 3]]],
      ["field", "Record", 8, undefined],
      ["field", "Reference number", 3, [[false, 3]]],
      ["field", "Region", 4, undefined],
    ],
  );
  assert.equal(new Set(entries.map((entry) => entry.id)).size, 8);
});

test("visits a schema receiver without looking inside description values or metadata", () => {
  const text = `z.object({ id: z.string().describe("Id") })
    .describe(prompt\`Read \${v.description("private")}\`, v.description("private"))`;
  const { entries } = scan([{ path: "schema.ts", text }]);
  assert.deepEqual(
    entries.map(({ text, holes }) => [text, holes]),
    [
      ["Read {{…}}", 1],
      ["Id", 0],
    ],
  );
});
