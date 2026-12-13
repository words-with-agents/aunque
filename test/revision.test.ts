import test from "node:test";
import assert from "node:assert/strict";
import { compareRevisions } from "../src/revision.ts";
import { analyzeClauses } from "../src/clauses.ts";

const entry = (text: string, path = "after") => ({
  text,
  id: "private-name",
  kind: "prompt",
  holes: 0,
  source: { path, line: 3, column: 7 },
});

const compare = (a: string, b: string) =>
  compareRevisions(entry(a, "before"), entry(b), { tokens: 10 });

test("distinguishes a hardened permission, a reversed ban and an ordinary modality change", () => {
  for (const [a, b, code] of [
    ["Puedes omitir las notas.", "Debes omitir las notas.", "strengthened"],
    ["Never publish the report.", "Publish the report.", "inverted"],
    ["Publica el informe.", "No publiques el informe.", "inverted"],
    ["You must read the form.", "You may read the form.", "modality"],
  ]) {
    const result = compare(a, b);
    assert.deepEqual(
      result.diagnostics.map((d) => d.code),
      ["revision." + code],
    );
    assert.deepEqual(result.diagnostics[0].source, entry(b).source);
    assert.deepEqual(result.diagnostics[0].related, entry(a, "before").source);
    assert.equal(result.score?.fidelity, 0);
    assert.equal(result.score?.per100, null);
  }
});

test("matches multiple clauses by scope instead of order", () => {
  const x = "If approved, publish the form.";
  const y = "If blocked, do not publish the form.";
  const same = compare(x + "\n" + y, y + "\n" + x);
  assert.deepEqual(same.diagnostics, []);
  assert.equal(same.score?.fidelity, 100);
  assert.deepEqual(same.score?.per100, { facts: 0, instructions: 20 });
  const changed = compare(
    x + "\n" + y,
    "If blocked, publish the form.\nIf approved, do not publish the form.",
  );
  assert.deepEqual(
    changed.diagnostics.map((d) => d.code),
    ["revision.inverted", "revision.inverted"],
  );
  assert.equal(changed.diagnostics[0].related?.line, 3);
  assert.equal(changed.diagnostics[0].source.line, 4);
  const unknown = compare(
    x + "\n" + y,
    "If ready, publish the form.\nIf cancelled, publish the form.",
  );
  assert.ok(unknown.diagnostics.every((d) => d.code === "revision.ambiguous" && !d.related));
  assert.equal(unknown.diagnostics.length, 4);
  assert.equal(unknown.score, null);
});

test("tracks omissions, new instructions and duplicates independently", () => {
  const result = compare("Run tests.\nRead the form.", "Run tests.\nRun tests.\nDelete the form.");
  assert.deepEqual(result.diagnostics.map((d) => d.code).sort(), [
    "revision.added",
    "revision.removed",
    "revision.repeated",
  ]);
  const duplicate = result.diagnostics.find((d) => d.code === "revision.repeated");
  assert.equal(duplicate?.source.line, 4);
  assert.equal(duplicate?.related?.line, 3);
  assert.equal(result.score?.per100, null);
  assert.equal(result.score?.lost.length, 1);
  assert.equal(result.after.instructions, 2);
  assert.equal(compare("Run tests.", "Run tests.\nRun tests.").score?.per100?.instructions, 10);
});

test("preserves explicit exceptions and detects edits to guards", () => {
  for (const [a, b, code] of [
    ["Publish the form unless blocked.", "Publish the form.", "exception"],
    ["Salvo si hay dudas, publica el informe.", "Publica el informe.", "exception"],
    ["Si hay permiso, publica el informe.", "Si no hay permiso, publica el informe.", "condition"],
    ["Read the report.", "If needed, read the report.", "condition"],
  ]) {
    const result = compare(a, b);
    assert.deepEqual(
      result.diagnostics.map((d) => d.code),
      ["revision." + code],
    );
    assert.equal(result.score?.per100, null);
  }
});

test("distinguishes edits to conditions from edits to exceptions on the same instruction", () => {
  const original = "If ready, publish the form unless blocked.";
  for (const [revised, codes] of [
    ["If approved, publish the form unless blocked.", ["revision.condition"]],
    ["If ready, publish the form unless delayed.", ["revision.exception"]],
    ["If approved, publish the form unless delayed.", ["revision.condition", "revision.exception"]],
    ["Unless blocked, publish the form if ready.", []],
  ] as const) {
    const result = compare(original, revised);
    assert.deepEqual(result.diagnostics.map(({ code }) => code), codes);
    assert.equal(result.score?.fidelity, codes.length ? 0 : 100);
  }
});

test("only caller-confirmed facts count, and deleting one suppresses density", () => {
  const fact = "El catálogo tiene doce entradas.";
  const base = entry(fact + "\nRevisa el texto.", "before");
  const revised = entry("Revisa el texto.\n" + fact);
  assert.equal(compareRevisions(base, revised, { tokens: 9 }).score, null);
  const options = { tokens: 20, facts: [fact] };
  const compared = compareRevisions(base, revised, options);
  assert.deepEqual(compared.before, { facts: 1, instructions: 1, abstentions: 0 });
  assert.deepEqual(compared.score?.per100, { facts: 5, instructions: 5 });
  const loss = compareRevisions(base, entry("Revisa el texto."), options);
  assert.equal(loss.score?.fidelity, 50);
  assert.equal(loss.score?.per100, null);
  assert.equal(loss.diagnostics[0].code, "revision.removed");
  assert.doesNotMatch(JSON.stringify(loss), /catálogo|private-name/);
});

test("unknown, skipped and dynamic content disqualifies both versions", () => {
  for (const hidden of [
    "¿Publicas el acta?",
    "Only if ready, send a message.",
    "This is unclassified.",
    "```\nPublish the form.\n```",
    "Example: Publish the form.",
    "`Never send it.`",
    "Send {{…}}.",
    "# Draft",
  ]) {
    const raw = "Run tests.\n" + hidden;
    for (const [a, b] of [
      [raw, "Run tests."],
      ["Run tests.", raw],
    ]) {
      const result = compare(a, b);
      assert.equal(result.score, null);
      assert.ok(result.diagnostics.some((d) => d.code === "revision.unclassified"));
    }
  }
  assert.equal(compare("Run tests. Example: Read a sample.", "Run tests.").score, null);
  const same = entry("Run tests.");
  assert.equal(compareRevisions(same, { ...same, holes: 1 }, { tokens: 1 }).score, null);
});

test("numbered and bold instructions preserve origin, only the caller supplies tokens", () => {
  const original = entry("1. **Run tests.** Read the report.", "before");
  const revised = entry("1. **Run tests.** Never read the report.");
  const result = compareRevisions(original, revised);
  assert.equal(result.score, null);
  assert.deepEqual(
    result.diagnostics.map(({ code, source, related }) => [code, source.column, related?.column]),
    [["revision.inverted", 25, 25]],
  );
  assert.equal(compareRevisions(original, revised, { tokens: 9 }).score?.fidelity, 50);
  assert.throws(() => compareRevisions(original, revised, { tokens: 0 }), RangeError);
});

test("endColumn is exclusive for instructions and abstentions on the original line", () => {
  const source = entry("- **Run tests.** Maybe later.\r\nOpen the file.");
  const { clauses, abstentions } = analyzeClauses(source);
  assert.deepEqual(
    clauses.map((c) => [c.source.column, c.endColumn]),
    [
      [11, 23],
      [1, 15],
    ],
  );
  assert.deepEqual(
    abstentions.map((c) => [c.source.column, c.endColumn]),
    [[24, 36]],
  );
});
