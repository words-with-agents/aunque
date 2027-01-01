import assert from "node:assert/strict";
import test from "node:test";
import manifest from "../package.json" with { type: "json" };

test("the published scanner binds prompt tags without installing the TypeScript toolchain", async () => {
  assert.equal("typescript" in manifest.dependencies, false);
  const { scan } = await import("aunque");
  const text = "import { prompt as p } from 'example'; p`Read`; function f(p) { p`Skip` }";
  const { entries } = scan([{ path: "example.ts", text }]);
  assert.deepEqual(entries.map((entry) => entry.text), ["Read"]);
});
