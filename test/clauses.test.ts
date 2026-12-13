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
Publica el informe y envía el correo.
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
