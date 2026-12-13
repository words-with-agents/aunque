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

test("binds a direct object inside one ordering constraint without requiring its target", () => {
  for (const [sentence, action, target] of [
    ["Confirm the library before you save it.", "confirm the library", "save the library"],
    ["Show the ABC draft before saving it.", "show the ABC draft", "save the ABC draft"],
    ["Confirma la lista antes de guardarla.", "confirmar la lista", "guardar la lista"],
  ]) {
    const { nodes, diagnostics } = read("## If ready\n- " + sentence);
    const rules = nodes.filter((n) => n.kind === "directive");
    assert.equal(rules.length, 1, sentence);
    assert.deepEqual(diagnostics, []);
    assert.equal(rules[0].action, action);
    assert.equal(rules[0].conditions[0].atom, "ready");
    assert.deepEqual(rules[0].temporal, { relation: "before", action: target, event: false });
  }
  for (const sentence of [
    "Get a copy of the report before you save it.",
    "Read the forms before saving it.",
    "Confirma la lista antes de guardarlo.",
    "If the list is ready, check the report before publishing it.",
    "Confirm the list and the draft before you save it.",
  ])
    assert.equal(read(sentence).coverage.directive, 0, sentence);
});

test("keeps the polarity and exception when an action and its condition share an object", () => {
  const text = [
    "Leave the tool in place unless asked to remove it.",
    "If a decision is not yours, write it in the report.",
  ].join("\n");
  const { nodes } = read(text);
  assert.deepEqual(
    nodes.map((n) => n.kind === "directive" && [n.action, ...n.conditions]),
    [
      [
        "leave the tool in place",
        { atom: "asked to remove the tool", positive: false, exception: true },
      ],
      [
        "write the decision in the report",
        { atom: "a decision is yours", positive: false, exception: false },
      ],
    ],
  );
  assert.equal(read("If the report needs a change, write it in the log.").coverage.directive, 0);
  assert.equal(read("If there is one page, use it.").coverage.directive, 0);
});

test("uses one span for a wrapped instruction and keeps adjacent sentences and source order", () => {
  const text = "## If ready\r\n- Review. Use a fresh\r\n  copy of the report. Save.";
  const { nodes, diagnostics, coverage } = read(text, { scope: "work", rank: 2 });
  const commands = nodes.filter((n) => n.kind === "directive");
  assert.deepEqual(diagnostics, []);
  assert.equal(coverage.unresolved, 0);
  assert.deepEqual(
    commands.map((n) => n.action),
    ["review", "use a fresh copy of the report", "save"],
  );
  const [, command, last] = commands;
  assert.equal(text.slice(command.start, command.end), "Use a fresh\r\n  copy of the report.");
  assert.deepEqual(command.source, { path: "guide.md", line: 13, column: 11 });
  assert.equal(command.endColumn, 22);
  assert.equal(command.conditions[0].atom, "ready");
  assert.equal(command.guardSource?.line, 12);
  assert.equal(command.scope, "work");
  assert.equal(command.rank, 2);
  assert.equal(command.branches[0].when, true);
  assert.equal(last.source.column, 23);
  assert.equal(last.source.line, 14);
});

test("reassembles one instruction only with its complete restriction", () => {
  for (const text of [
    "Never publish\nwithout approval.",
    "No publiques\nsin permiso.",
    "Usa una copia\nnueva del informe.",
    "Do not edit\nfiles while a delegate reviews the checkout.",
    "No edites el texto\nmientras se revisa el borrador.",
    "Review the report\nbefore saving the report.",
  ]) {
    const { nodes, diagnostics } = read(text);
    const plain = read(text.replace("\n", " ")).nodes[0];
    assert.equal(nodes.length, 1, text);
    assert.deepEqual(diagnostics, [], text);
    assert.ok(plain.kind === "directive" && nodes[0].kind === "directive", text);
    for (const key of ["action", "norm", "conditions", "temporal"] as const)
      assert.deepEqual(nodes[0][key], plain[key], text);
  }
  for (const text of [
    "Use native\nreviewers that share the context, including on rechecks.",
    "Publish\nsave.",
    "Review the draft\nif ready\nonly after approval.",
    "Use a fresh\n`copy` of the document.",
    "Keep the copy\nif they approve it.",
    "Review the plan\nif {{ approved }}.",
    "Never publish\nonly if paid.",
  ])
    assert.equal(read(text).coverage.directive, 0, text);
});

test("the duration of a prohibition is a guard shared with the conflicting action", () => {
  const text = "Do not edit\nfiles while a delegate reviews the checkout.";
  const [node] = read(text).nodes;
  assert.ok(node.kind === "directive");
  assert.equal(node.norm, "mustNot");
  assert.equal(node.action, "edit files");
  assert.deepEqual(node.conditions, [
    { atom: "a delegate reviews the checkout", positive: true, exception: false },
  ]);
});

test("uses the full sentence to bind a wrapped temporal object", () => {
  for (const gap of [" ", "\n"]) {
    const [node] = read("Revisa la lista" + gap + "antes de guardarla.").nodes;
    assert.ok(node.kind === "directive");
    assert.deepEqual(node.temporal, {
      relation: "before",
      action: "guardar la lista",
      event: false,
    });
    assert.equal(read("Revisa la lista" + gap + "antes de guardarlo.").coverage.directive, 0);
  }
});

test("inherits a duration from a list introduction before applying the exception", () => {
  const { nodes } = read("Mientras dure la revisión:\n- No publiques\n  sin permiso.");
  const rule = nodes.find((n) => n.kind === "directive");
  assert.equal(rule?.norm, "mustNot");
  assert.equal(rule?.guardSource?.line, 12);
  assert.deepEqual(rule?.conditions, [
    { atom: "dure la revisión", positive: true, exception: false },
    { atom: "permiso", positive: false, exception: true },
  ]);
});

test("a necessary duration never becomes a sufficient condition", () => {
  for (const text of [
    "Publica el informe solo\nmientras esté activo.",
    "Publica el informe sólo mientras esté activo.",
    "Publish the report only while active.",
    "Publish the report only\nwhile active.",
    "Only while active:\n- Publish the report.",
  ]) {
    const result = read(text);
    assert.equal(result.coverage.directive, 0, text);
    assert.ok(result.diagnostics.some((d) => d.code === "compiler.review"), text);
  }
});
