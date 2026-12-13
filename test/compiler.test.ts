import test from "node:test";
import assert from "node:assert/strict";
import { compilePrompt, type CompileOptions } from "../src/compiler.ts";

function read(text: string, options?: CompileOptions) {
  return compilePrompt(
    {
      text,
      kind: "instructions",
      id: "guide#1",
      holes: 0,
      source: { path: "guide.md", line: 12, column: 8 },
      branches: [{ source: { path: "a.ts", line: 5, column: 9 }, when: true }],
    },
    options,
  );
}

test("preserves source coordinates, authority and branch provenance", () => {
  const text = "Save 🧪. Never publish.\r\n- Envía el recibo.";
  const { nodes, coverage } = read(text, { scope: "review", rank: 2 });
  assert.deepEqual(coverage, { directive: 3, fact: 0, unresolved: 0, excluded: 0, holes: 0 });
  assert.deepEqual(
    nodes.map((n) => [text.slice(n.start, n.end), n.source.line, n.source.column, n.endColumn]),
    [
      ["Save 🧪.", 12, 8, 16],
      ["Never publish.", 12, 17, 31],
      ["Envía el recibo.", 13, 3, 19],
    ],
  );
  assert.equal(new Set(nodes.map((n) => n.id)).size, 3);
  assert.ok(nodes.every((n) => n.scope === "review" && n.rank === 2 && n.branches[0].when));
  assert.throws(() => read(text, { rank: -1 }), RangeError);
});

test("binds a temporal reference without requiring the referenced action", () => {
  const { nodes } = read(`Antes de publicar, revisa el informe.
After reviewing the report, send the invoice.
Before saving, check the file.
No publiques hasta que pase la revisión.
Review the report before publishing the report.
Guarda el recibo después de enviar la factura.
Do not publish until the tests pass.
After approval, you may publish.
If ready, before running the build, verify the cache.`);
  assert.equal(nodes.length, 9);
  assert.deepEqual(
    nodes.map(
      (n) =>
        n.kind === "directive" && [
          n.norm,
          n.action,
          n.temporal?.relation,
          n.temporal?.action,
          n.temporal?.event,
          n.conditions[0]?.atom,
        ],
    ),
    [
      ["must", "revisar el informe", "before", "publicar", false, undefined],
      ["must", "send the invoice", "after", "review the report", false, undefined],
      ["must", "check the file", "before", "save", false, undefined],
      ["mustNot", "publicar", "until", "pase la revisión", true, undefined],
      ["must", "review the report", "before", "publish the report", false, undefined],
      ["must", "guardar el recibo", "after", "enviar la factura", false, undefined],
      ["mustNot", "publish", "until", "the tests pass", true, undefined],
      ["may", "publish", "after", "approval", true, undefined],
      ["must", "verify the cache", "before", "run the build", false, "ready"],
    ],
  );
});

test("keeps dynamic references, mixed timing and unclear negations unresolved", () => {
  for (const text of [
    "After review and approval, publish.",
    "Before saving, check and then send.",
    "Review before sending unless approved.",
    "Before publishing, send the report after approval.",
    "Before {{ action }}, send.",
    "After approval, do not forget to not publish.",
    "Would you review before publishing?",
    "No publiques hasta que termine o se cancele.",
  ])
    assert.equal(read(text).coverage.directive, 0, text);
});

test("tracks a single list condition by source and resumes at a new paragraph", () => {
  const text =
    "If approved:\n\n- Review the report.\n- Send the invoice after reviewing the report.\n\nSave a draft.";
  const result = read(text);
  const commands = result.nodes.filter((n) => n.kind === "directive");
  assert.deepEqual(
    commands.map((c) => [c.action, c.conditions[0]?.atom, c.guardSource?.line]),
    [
      ["review the report", "approved", 12],
      ["send the invoice", "approved", 12],
      ["save a draft", undefined, undefined],
    ],
  );
  assert.equal(commands[1].temporal?.action, "review the report");
  assert.equal(commands[1].source.column, 3);
  assert.equal(commands[1].source.line, 15);
  assert.equal(result.coverage.unresolved, 0);
  const unsupported = read("If approved or signed:\n\n- Publish.\n- Send the invoice.");
  assert.equal(unsupported.coverage.directive, 0);
  assert.equal(
    read("Unless blocked:\n- Guarda el recibo.").nodes.some(
      (n) => n.kind === "directive" && n.conditions[0].exception && !n.conditions[0].positive,
    ),
    true,
  );
});

test("respects unsupported modal verbs, marked facts, quoted examples and dynamic holes", () => {
  const text = `Do not overwrite the database.
You must compress the image.
Debes archivar el informe.
Nunca borres el informe.
You may have seen the instructions.
This export contains seven rows.
Review {{ file }}.
> Never delete.
## Examples
Publish.
## Rules
\`\`\`
Never publish.
\`\`\`
Review the invoice.`;
  const result = read(text, { facts: ["This export contains seven rows."] });
  assert.deepEqual(
    result.nodes.filter((n) => n.kind === "directive").map((n) => n.action),
    [
      "overwrite the database",
      "compress the image",
      "archivar el informe",
      "borrar el informe",
      "review the invoice",
    ],
  );
  assert.equal(result.coverage.fact, 1);
  assert.equal(result.coverage.unresolved, 2);
  assert.ok(result.coverage.excluded >= 5);
  assert.equal(result.coverage.holes, 1);
  assert.equal(
    result.nodes.filter((n) => n.kind === "unresolved" && n.reason === "dynamic").length,
    1,
  );
});

test("keeps the guard on emphasized and ATX headings, including across fenced samples", () => {
  for (const header of [
    "**If approved:**",
    "**If approved**:",
    "## If approved:",
    "## If approved",
  ]) {
    const { nodes } = read(header + "\n\n```\n## Other\n```\n- Publish.");
    const rules = nodes.filter((n) => n.kind === "directive");
    assert.equal(rules.length, 1, header);
    assert.equal(rules[0].conditions[0]?.atom, "approved", header);
    assert.equal(rules[0].guardSource?.line, 12);
  }
  assert.equal(read("If approved:\n\nSave it.").coverage.directive, 0);
  assert.equal(read("## Si aprobado o firmado:\n- Publica.").coverage.directive, 0);
  assert.equal(read("```\n## If approved:\n```\n- Publish.").coverage.directive, 1);
});

test("necessary timing constraints do not create an obligation to act", () => {
  for (const text of ["Publish only after review.", "Publica solo después de revisar."]) {
    assert.equal(read(text).coverage.directive, 0, text);
    assert.equal(read(text).diagnostics[0]?.code, "compiler.review", text);
  }
});

test("requests review for necessary conditions and distributive instructions", () => {
  for (const text of [
    "Only if ready, send a receipt.",
    "Sólo si el pedido está listo, envía el recibo.",
    "For every task, save the result.",
    "Para cada tarea, guarda el resultado.",
    "Send a file for each order.",
    "Envía un archivo por cada pedido.",
  ]) {
    const { coverage, diagnostics } = read(text);
    assert.equal(coverage.unresolved, 1, text);
    assert.equal(diagnostics[0]?.code, "compiler.review", text);
  }
  assert.equal(read("Does each record have a name?").diagnostics.length, 0);
});

test("keeps lists under necessary or temporal conditions out of unconditional rules", () => {
  for (const header of [
    "Only if approved:",
    "## Solo si hay permiso",
    "Before publishing:",
    "## Después de publicar",
    "For every record:",
    "Por cada pedido:",
  ]) {
    const { nodes, diagnostics } = read(header + "\n- Review before publishing.\n\n## End\nSave.");
    assert.deepEqual(
      nodes.filter((n) => n.kind === "directive").map((n) => n.action),
      ["save"],
      header,
    );
    assert.ok(
      diagnostics.some((d) => d.code === "compiler.review" && d.source.line === 12),
      header,
    );
  }
});

test("keeps list items unresolved under unsupported plain and ATX scope headers", () => {
  for (const title of [
    "Only if approved",
    "Solo si hay permiso",
    "For each chapter",
    "Por cada capítulo",
  ]) {
    for (const header of [title + ":", "## " + title, "## " + title + " ##"]) {
      const { nodes, diagnostics } = read(header + "\n- Publish.\n- Publica.\n\n## Rules\n- Save.");
      assert.deepEqual(
        nodes.filter((n) => n.kind === "directive").map((n) => n.action),
        ["save"],
        header,
      );
      assert.equal(nodes.filter((n) => n.kind === "unresolved").length, 3, header);
      assert.equal(diagnostics[0]?.code, "compiler.review", header);
      assert.equal(diagnostics[0]?.source.line, 12, header);
    }
  }
});

test("reads list exception aliases using the inline guard grammar", () => {
  for (const [header, atom] of [
    ["Except when blocked:", "blocked"],
    ["## Salvo si hay permiso", "hay permiso"],
  ]) {
    const rule = read(header + "\n- Publica.").nodes.find((n) => n.kind === "directive");
    assert.deepEqual(rule?.conditions, [{ atom, positive: false, exception: true }], header);
    assert.equal(rule?.guardSource?.line, 12);
  }
});

test("commented headings cannot create or clear guards", () => {
  for (const comment of ["<!--\n## Notes\n-->", "<!--\n```\n## Notes\n-->"]) {
    const rule = read("## If approved:\n" + comment + "\n- Publish.").nodes.find(
      (n) => n.kind === "directive",
    );
    assert.deepEqual(rule?.conditions, [{ atom: "approved", positive: true, exception: false }]);
  }
  const rule = read("<!--\n## If approved:\n-->\n- Publish.").nodes.find(
    (n) => n.kind === "directive",
  );
  assert.deepEqual(rule?.conditions, []);
  const visibleReset = read("## If approved:\n## Rules\n- Publish.").nodes.find(
    (n) => n.kind === "directive",
  );
  assert.deepEqual(visibleReset?.conditions, []);
});

test("visible headings with inline comments still open and clear guards", () => {
  const { nodes } = read(`## If approved: <!-- internal note -->
- Publish.
## General <!-- internal note -->
- Save.`);
  const rules = nodes.filter((n) => n.kind === "directive");
  assert.deepEqual(
    rules.map((rule) => [rule.action, rule.conditions[0]?.atom]),
    [
      ["publish", "approved"],
      ["save", undefined],
    ],
  );
  assert.deepEqual(rules[0].guardSource, { path: "guide.md", line: 12, column: 11 });
});

test("links gerunds with bare objects to independently emitted actions", () => {
  for (const [action, reference, relation] of [
    ["Run tests", "Before running tests", "before"],
    ["Review code", "After reviewing code", "after"],
  ]) {
    const { nodes } = read(`${action}. ${reference}, check the file.`);
    const rules = nodes.filter((n) => n.kind === "directive");
    assert.deepEqual(
      rules.map((rule) => rule.action),
      [action.toLowerCase(), "check the file"],
    );
    assert.deepEqual(rules[1].temporal, { relation, action: rules[0].action, event: false });
  }
});

test("keeps opaque temporal references that start with action-like nouns", () => {
  for (const [text, action] of [
    ["After test results arrive, send the invoice.", "test results arrive"],
    ["After review completes, publish the agenda.", "review completes"],
    ["After testing finishes, send the invoice.", "testing finishes"],
    ["After testing logs an error, send the invoice.", "testing logs an error"],
    ["After review, publish the agenda.", "review"],
  ]) {
    const rule = read(text).nodes.find((n) => n.kind === "directive");
    assert.deepEqual(rule?.temporal, { relation: "after", action, event: true }, text);
  }
  const rule = read("After you review the report, send the invoice.").nodes.find(
    (n) => n.kind === "directive",
  );
  assert.deepEqual(rule?.temporal, {
    relation: "after",
    action: "review the report",
    event: false,
  });
});

test("does not reinterpret modal modifiers as action verbs", () => {
  for (const text of [
    "You must first review the report.",
    "You must then send the invoice.",
    "Do not even open the file.",
    "You must once review the report.",
    "You must twice check the file.",
    "If approved, you must first compress the image.",
    "After approval, you must first send the invoice.",
  ]) {
    assert.equal(read(text).coverage.directive, 0, text);
    assert.equal(read(text).coverage.unresolved, 1, text);
  }
});
