import assert from "node:assert/strict";
import test from "node:test";
import { analyzeProgram, compilePrompt, doctor } from "../src/index.ts";
import { fixture } from "./fixtures/evaluate.ts";

for (const [urgent, atom, variants] of [
  [
    "Si es urgente, publica el informe.",
    "está aprobado",
    [
      "Si no está aprobado, no publiques el informe.",
      "No publiques el informe si no está aprobado.",
      "Publica el informe solo si está aprobado.",
      "Publica el informe únicamente si está aprobado.",
      "Publica el informe solamente si está aprobado.",
      "Publica el informe sólo si está aprobado.",
    ],
  ],
  [
    "If urgent, publish the report.",
    "approved",
    [
      "If not approved, do not publish the report.",
      "Do not publish the report unless approved.",
      "Publish the report only if approved.",
      "Never publish the report unless approved.",
    ],
  ],
] as const) {
  test("equivalent restrictions give the same four decisions with " + urgent, () => {
    for (const variant of variants) {
      const text = variant + "\n" + urgent;
      const { nodes } = compilePrompt(fixture(text));
      const [first, second] = nodes;
      assert.ok(first.kind === "directive" && second.kind === "directive", variant);
      assert.equal(first.action, second.action, variant);
      assert.equal(first.norm, "mustNot", variant);
      assert.equal(first.conditions[0].atom, atom);
      assert.equal(first.conditions[0].positive, false);
      const { groups } = analyzeProgram(nodes);
      assert.equal(groups.length, 1);
      assert.deepEqual(
        groups[0].decisions.map((d) => d.status),
        ["clear", "gap", "conflict", "clear"],
      );
      const report = doctor([{ path: "guide.md", text }]);
      assert.deepEqual(
        report.diagnostics.map((d) => d.code),
        ["logic.conflict"],
      );
    }
  });
}

test("ambiguous restrictions cannot silently become commands", () => {
  for (const text of [
    "Puedes publicar el informe únicamente si está aprobado.",
    "Publica el informe solamente si está aprobado y firmado.",
    "Publica el informe únicamente si no está bloqueado.",
    "No publiques el informe solo si hay permiso.",
  ]) {
    const { coverage } = compilePrompt(fixture(text));
    assert.equal(coverage.directive, 0, text);
    assert.equal(coverage.unresolved, 1, text);
  }
});
