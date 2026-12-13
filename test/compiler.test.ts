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

test("keeps wrapped objects and their restrictions together", () => {
  for (const [head, tail] of [
    ["Never publish", "the report without approval."],
    ["Do not edit", "source files while a delegate reviews the checkout."],
  ]) {
    const text = `${head}\n${tail}`;
    const [expected] = read(`${head} ${tail}`).nodes;
    const { nodes } = read(text);
    assert.equal(nodes.length, 1);
    const [actual] = nodes;
    assert.ok(actual.kind === "directive" && expected.kind === "directive", text);
    assert.equal(actual.action, expected.action);
    assert.equal(actual.norm, expected.norm);
    assert.deepEqual(actual.conditions, expected.conditions);
    assert.equal(text.slice(actual.start, actual.end), text);
    assert.equal(actual.endColumn, tail.length + 1);
  }
});

test("reviews clitics on opaque Spanish temporal verbs but not names", () => {
  assert.equal(read("No publiques el informe hasta que puedas revisarlo.").nodes[0].kind, "unresolved");
  const [node] = read("Revisa el informe antes de enviar el resumen a Carlos.").nodes;
  assert.ok(node.kind === "directive");
  assert.equal(node.temporal?.action, "enviar el resumen a Carlos");
});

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

test("preserves the literal object and citation of a final imperative prerequisite", () => {
  const text = "- Send the PDF only if the tests pass.";
  const { nodes, diagnostics } = read(text, { scope: "release", rank: 2 });
  assert.deepEqual(diagnostics, []);
  assert.equal(nodes.length, 1);
  const [node] = nodes;
  assert.ok(node.kind === "directive");
  assert.equal(node.norm, "mustNot");
  assert.equal(node.action, "send the PDF");
  assert.deepEqual(node.conditions, [{ atom: "the tests pass", positive: false, exception: false }]);
  assert.equal(text.slice(node.start, node.end), text.slice(2));
  assert.equal(node.scope, "release");
  assert.equal(node.rank, 2);
  assert.equal(node.branches[0].when, true);
});

test("does not flatten permissions, complex prerequisites or dependent text into bans", () => {
  for (const text of [
    "You may publish the draft only if approved.",
    "You must publish the draft only if approved.",
    "Do not publish the draft only if approved.",
    "Publish the draft only if not approved.",
    "Publish the draft only if the editor hasn't approved.",
    "Publish the draft only if approved and signed.",
    "Publish the draft only if approved otherwise delete the draft.",
    "Publish the draft only if approved only if urgent.",
    "Publish the draft if urgent only if approved.",
    "Publish the draft before sending only if approved.",
    "Publish the draft for each task only if approved.",
    "Review and publish the draft only if approved.",
    "Ship the draft only if approved.",
    "Publish it only if approved.",
    "Send this only if approved.",
    "Publish the draft only if it passes.",
    "Publish `draft` only if approved.",
    "Publish {{ draft }} only if approved.",
    "If urgent:\n- Publish the draft only if approved.",
    "Publish the draft\nonly if approved.",
    "Only if approved, publish the draft.",
  ])
    assert.equal(read(text).coverage.directive, 0, text);
});

test("requests review for negated prerequisites and additional guards", () => {
  for (const text of [
    "Publish the draft only if nobody objects.",
    "Publish the draft only if nothing fails.",
    "Publish the draft only if none fail.",
    "Publish the draft only if approved contingent on consent.",
    "Publish the draft only if approved as long as the editor signs.",
    "Publish the draft only if approved assuming the editor signs.",
    "Publish the draft subject to legal review only if approved.",
  ]) {
    const { coverage, diagnostics } = read(text);
    assert.equal(coverage.directive, 0, text);
    assert.ok(diagnostics.some((d) => d.code === "compiler.review"), text);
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
    ["Read the brief before saving it.", "read the brief", "save the brief"],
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

test("keeps possible second directives available for review rather than joining them", () => {
  for (const text of [
    "Review the report\nyou may save the draft.",
    "Review the report\nyou are allowed to save the draft.",
    "Revisa la nota\npublícala.",
    "Review the report\ncompress the image.",
    "Review the report\narchive.",
  ]) {
    const { nodes, diagnostics } = read(text);
    assert.deepEqual(nodes.map((node) => node.kind), ["unresolved", "unresolved"], text);
    assert.ok(diagnostics.some((d) => d.code === "compiler.review"), text);
  }
});

test("binds English pronouns only with evidence of agreement", () => {
  for (const [text, action, target] of [
    ["Check the status before updating it.", "check the status", "update the status"],
    ["List the children before calling them.", "list the children", "call the children"],
    ["If the status is outdated, update it.", "update the status", undefined],
  ] as const) {
    const [node] = read(text).nodes;
    assert.ok(node.kind === "directive", text);
    assert.equal(node.action, action);
    assert.equal(node.temporal?.action, target);
  }
  for (const text of [
    "Check the status before updating them.",
    "List the children before calling it.",
    "List the series before calling it.",
    "List the series before calling them.",
  ])
    assert.equal(read(text).coverage.directive, 0, text);
});

test("does not split the duration noun in a while into a guard", () => {
  for (const [text, action, atom] of [
    ["Wait a while for approval.", "wait a while for approval"],
    ["Wait a little while for approval.", "wait a little while for approval"],
    ["Wait a while for approval while the request is open.", "wait a while for approval", "the request is open"],
  ] as const) {
    const [node] = read(text).nodes;
    assert.ok(node.kind === "directive", text);
    assert.equal(node.action, action);
    assert.deepEqual(node.conditions, atom ? [{ atom, positive: true, exception: false }] : []);
  }
});

test("looks for a Spanish temporal clitic on the target verb, not its object", () => {
  for (const gap of [" ", "\n"]) {
    const [node] = read(`Revisa el informe${gap}antes de enviar el resumen a Carlos.`).nodes;
    assert.ok(node.kind === "directive");
    assert.deepEqual(node.temporal, {
      relation: "before",
      action: "enviar el resumen a Carlos",
      event: false,
    });
    assert.equal(read(`Revisa el informe${gap}antes de enviarlo a Carlos.`).coverage.directive, 0);
  }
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

test("keeps a second directive separate after dotted initials", () => {
  const text = "Never publish in the U.S. Save the draft.";
  const { nodes, diagnostics } = read(text);
  assert.deepEqual(diagnostics, []);
  assert.deepEqual(
    nodes.filter((node) => node.kind === "directive").map(({ norm, start, end }) => [
      norm,
      text.slice(start, end),
    ]),
    [["mustNot", "Never publish in the U.S."], ["must", "Save the draft."]],
  );
});

test("binds an attached pronoun to one Spanish object in a leading condition", () => {
  for (const [sentence, action] of [
    ["Si menciona una carpeta, ábrela desde el editor.", "abrir la carpeta desde el editor"],
    ["Si menciona una carpeta, **ábrela**.", "abrir la carpeta"],
    ["Si menciona un borrador, revísalo.", "revisar el borrador"],
    [
      "Si hay una nota, añádela en la carpeta de trabajo.".normalize("NFD"),
      "añadir la nota en la carpeta de trabajo",
    ],
  ]) {
    const [rule] = read(sentence).nodes;
    assert.ok(rule.kind === "directive", sentence);
    assert.equal(rule.action, action);
    assert.equal(rule.norm, "must");
    assert.equal(sentence.slice(rule.start, rule.end), sentence);
    assert.deepEqual(rule.conditions, [
      { atom: sentence.slice(3, sentence.indexOf(",")), positive: true, exception: false },
    ]);
  }
  for (const sentence of [
    "Si menciona una carpeta, ábrelo.",
    "Si menciona una nota y una carta, revísala.",
    "Si menciona una carpeta en una carta, revísala.",
    "Si menciona una nota, revísala salvo si es privada.",
  ]) {
    const [node] = read(sentence).nodes;
    assert.equal(node.kind, "unresolved", sentence);
    assert.equal(node.independent, false, sentence);
  }
});
