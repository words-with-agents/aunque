import test from "node:test";
import assert from "node:assert/strict";
import { analyzeClauses } from "../src/clauses.ts";

function read(text: string) {
  return analyzeClauses({
    id: "guide#body",
    kind: "instructions",
    source: { path: "guide.md", line: 8, column: 5 },
    holes: 0,
    text,
  });
}

test("binds modality to the action and object in both languages", () => {
  for (const [prefix, action] of [
    [
      ["Always publish", "Never publish", "You may publish", "You do not have to publish"],
      "publish the report",
    ],
    [
      ["Publica", "No publiques", "Puedes publicar", "No hace falta publicar"],
      "publicar el informe",
    ],
  ] as const) {
    const object = action.slice(action.indexOf(" "));
    const { clauses, abstentions } = read(prefix.map((p) => p + object + ".").join(" "));
    assert.deepEqual(abstentions, []);
    assert.deepEqual(
      clauses.map((c) => c.action),
      Array(4).fill(action),
    );
    assert.deepEqual(
      clauses.map((c) => c.norm),
      ["must", "mustNot", "may", "needNot"],
    );
  }
  assert.deepEqual(
    read("Write the plan. Write the code.").clauses.map((c) => c.action),
    ["write the plan", "write the code"],
  );
});

test("binds prefix and suffix guards, including negation and unless", () => {
  const { clauses } = read(`Si hay aprobación, publica el informe.
No publiques el informe si no hay aprobación.
If the build is not ready, do not deploy.
Deploy if the build is ready.
Never publish unless approved.
No publiques salvo que haya aprobación.
If ready, publish the report unless blocked.
No omitas el resumen a menos que no haya espacio.`);
  assert.deepEqual(
    clauses.map(({ action, conditions }) => [
      action,
      ...conditions.map((c) => [c.atom, c.positive, c.exception]),
    ]),
    [
      ["publicar el informe", ["hay aprobación", true, false]],
      ["publicar el informe", ["hay aprobación", false, false]],
      ["deploy", ["the build is ready", false, false]],
      ["deploy", ["the build is ready", true, false]],
      ["publish", ["approved", false, true]],
      ["publicar", ["haya aprobación", false, true]],
      ["publish the report", ["ready", true, false], ["blocked", false, true]],
      ["omitir el resumen", ["haya espacio", true, true]],
    ],
  );
});

test("abstains from permissions with ambiguous negation, questions and unresolved slots", () => {
  const { clauses, abstentions } = read(`You may not publish.
Publish only if approved.
¿Puedes publicar el informe?
Run the {{…}} tests.
No hay garantía.
You might need to publish.
If ready or approved, publish.
You must not only publish.
Publica el informe o envía el correo.
You can publish the report?`);
  assert.deepEqual(clauses, []);
  assert.deepEqual(
    abstentions.map((a) => a.reason),
    [
      "ambiguous",
      "ambiguous",
      "question",
      "dynamic",
      "unsupported",
      "unsupported",
      "ambiguous",
      "ambiguous",
      "ambiguous",
      "question",
    ],
  );
});

test("retains UTF-16 offsets across list markers, blank lines, CRLF and two sentences", () => {
  const text = "  Publish. Never publish.\r\n\r\n- **No publiques.**\r\n2. You need not publish.";
  const { clauses } = read(text);
  assert.deepEqual(
    clauses.map((c) => [c.source.line, c.source.column, c.norm]),
    [
      [8, 7, "must"],
      [8, 16, "mustNot"],
      [10, 5, "mustNot"],
      [11, 4, "needNot"],
    ],
  );
  for (const [i, word] of ["Publish", "Never", "No publiques", "You need"].entries()) {
    assert.equal(clauses[i].entryId, "guide#body");
    assert.equal(clauses[i].id, "guide#body@" + text.indexOf(word));
  }
});

test("ignores examples, quoted commands, comments and code, including nested headings", () => {
  const { clauses } = read(
    `# Examples
Never publish.
## Further details
Never publish.
# Rules
> Never publish.
For example: Publish. Never publish.
Por ejemplo, publica. Nunca publiques.
~~~ts
Never publish.
~~~
    Never publish.
<!--
Never publish.
-->
` +
      '"Never publish. Never publish." Publish.\n' +
      "`Never publish. Never publish.`\n" +
      "«Nunca publiques. No publiques.»",
  );
  assert.deepEqual(
    clauses.map((c) => c.action),
    ["publish"],
  );
});

test("does not turn a conditional list into an unconditional prohibition", () => {
  const result = read(`If blocked:
- Never publish.

If ready, then publish.
You must always verify.
Can publish fail
No tienes que publicar.`);
  assert.deepEqual(
    result.clauses.map((c) => [c.action, c.norm, c.conditions.length]),
    [
      ["publish", "must", 1],
      ["verify", "must", 0],
      ["publicar", "needNot", 0],
    ],
  );
  assert.equal(result.abstentions.length, 3);
});

test("keeps explicit requests distinct from opinions, doubts and questions", () => {
  const { clauses, abstentions } = read(`Vale, por favor, no quiero que publiques el informe.
Quiero que revises el informe, por favor.
Asegúrate de no publicar el informe.
Vale, asegúrate de revisar el informe.
Quiero que no publiques el informe.
Por favor, si hay tiempo, revisa el informe.
No sé si publiques el informe.
No quiero que el informe sea público.
¿Puedes revisar el informe?
No me convence el informe.
No sé si revisaste el informe.`);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action]),
    [
      ["mustNot", "publicar el informe"],
      ["must", "revisar el informe"],
      ["mustNot", "publicar el informe"],
      ["must", "revisar el informe"],
      ["mustNot", "publicar el informe"],
      ["must", "revisar el informe"],
    ],
  );
  assert.equal(clauses.at(-1)?.conditions[0].atom, "hay tiempo");
  assert.equal(abstentions.length, 5);
});

test("keeps reminders positive and abstains from double negatives", () => {
  const { clauses, abstentions } = read(`Never forget to publish the report.
Don't forget to read the summary.
Nunca olvides enviar la nota.
No te olvides de revisar el acta.
Never forget to not publish.
Do not avoid publishing.
No dejes de publicar.
No quiero que no publiques.
You must never not publish.
Don't forget that the report is private.`);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action]),
    [
      ["must", "publish the report"],
      ["must", "read the summary"],
      ["must", "enviar la nota"],
      ["must", "revisar el acta"],
    ],
  );
  assert.equal(abstentions.length, 6);
});

test("permissions exclude facts, ability and tentative suggestions", () => {
  const text = `You may have seen the draft.
You may be right.
You can see the results.
You can probably publish the report.
You must be tired.
You should consider publishing.
Build failed.
Test results are pending.
Read access is restricted.
Puedes haber leído el informe.
Puedes ver las notas.
Puede que publiques mañana.
No hay resultados.
You may read the report.
Puedes leer el informe.`;
  const { clauses, abstentions } = read(text);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action]),
    [
      ["may", "read the report"],
      ["may", "leer el informe"],
    ],
  );
  assert.equal(abstentions.length, 13);
});

test("preserves object and condition identities", () => {
  const { clauses } = read(
    "Call getUser. Call getuser. Delete File-A. Delete file-a. If Ready, SEND Report. If ready, send Report.",
  );
  assert.deepEqual(
    clauses.map((c) => c.action),
    [
      "call getUser",
      "call getuser",
      "delete File-A",
      "delete file-a",
      "send Report",
      "send Report",
    ],
  );
  assert.deepEqual(
    clauses.slice(-2).map((c) => c.conditions[0].atom),
    ["Ready", "ready"],
  );
});

test("maps coordinated imperatives and list items back to exact spans", () => {
  const text = `- [ ] If Ready, publish the report and  send the note.
• Publica el informe y envía el correo.
3) Verify the release and close the issue.
- [x] Publish the draft.`;
  const { clauses } = read(text);
  assert.deepEqual(
    clauses.map((c) => [c.action, c.conditions[0]?.atom]),
    [
      ["publish the report", "Ready"],
      ["send the note", "Ready"],
      ["publicar el informe", undefined],
      ["enviar el correo", undefined],
      ["verify the release", undefined],
      ["close the issue", undefined],
    ],
  );
  const spans = clauses.map((c) => {
    const start = Number(c.id.split("@").at(-1));
    return text.slice(start, start + c.endColumn - c.source.column);
  });
  assert.deepEqual(spans, [
    "If Ready, publish the report",
    "send the note.",
    "Publica el informe",
    "envía el correo.",
    "Verify the release",
    "close the issue.",
  ]);
});

test("avoids guessing which action has an exception, deadline, negation or shared object", () => {
  const text = `If authorized:

- Publish.

Never publish unless authorized.
Publish the report and send the note unless approved.
Do not publish the report and send the note.
Read and write the form.
Read the report and then send the note.
Publica el informe y después envía la nota.
Never publish unless not not authorized.
Publish the report only when approved.`;
  const { clauses } = read(text);
  assert.equal(clauses.length, 1);
  assert.equal(clauses[0].norm, "mustNot");
  assert.deepEqual(clauses[0].conditions, [
    { atom: "authorized", positive: false, exception: true },
  ]);
});

test("abstains when a non-final modality can govern later joined actions", () => {
  for (const modality of ["you may", "do not", "no need to"]) {
    const text = `Run tests and ${modality} publish the report and deploy the app.`;
    const { clauses, abstentions } = read(text);
    assert.deepEqual(clauses, [], text);
    assert.deepEqual(abstentions.map(({ reason }) => reason), ["ambiguous"], text);
  }

  const { clauses } = read("Run tests and publish the report and do not deploy the app.");
  assert.deepEqual(clauses.map(({ norm }) => norm), ["must", "must", "mustNot"]);
});

test("negative exceptions stay local to the prohibition", () => {
  const { clauses, abstentions } = read(`You must never publish without approval.
Nunca publiques el informe sin autorización.
Never publish without approval unless requested.
If enabled, send the form unless blocked and save the draft.
No publiques sin permiso ni revisión.
You can publish the report.`);
  assert.deepEqual(
    clauses.map((c) => [c.norm, c.action, c.conditions]),
    [
      ["mustNot", "publish", [{ atom: "approval", positive: false, exception: true }]],
      [
        "mustNot",
        "publicar el informe",
        [{ atom: "autorización", positive: false, exception: true }],
      ],
    ],
  );
  assert.equal(abstentions.length, 4);
});

test("closes list restrictions at a new section", () => {
  const result = read("Never do this:\n- Delete.\n\n## Archive\n- Save.");
  assert.deepEqual(
    result.clauses.map((c) => c.action),
    ["save"],
  );
});

test("ends a sentence after dotted initials before a separate command, not inside a guard", () => {
  const { clauses, abstentions } = read(
    "Never publish in the U.S. Save the draft. If in the U.S. Open tournament, review.",
  );
  assert.deepEqual(abstentions, []);
  assert.deepEqual(
    clauses.map(({ norm, action, conditions }) => [norm, action, conditions[0]?.atom]),
    [
      ["mustNot", "publish in the U.S", undefined],
      ["must", "save the draft", undefined],
      ["must", "review", "in the U.S. Open tournament"],
    ],
  );
});

test("recognizes editorial imperatives without turning indicative negatives into commands", () => {
  const { clauses } = read(
    "No adivines. No inventes fechas. No traduzcas nombres. Corrige el texto. No descalifiques. Anota los cambios. Prioriza y enumera. Menciona el autor. No traduce nombres. Nunca inventa fechas.",
  );
  assert.deepEqual(
    clauses.map((c) => c.action),
    [
      "adivinar",
      "inventar fechas",
      "traducir nombres",
      "corregir el texto",
      "descalificar",
      "anotar los cambios",
      "priorizar",
      "enumerar",
      "mencionar el autor",
    ],
  );
});
