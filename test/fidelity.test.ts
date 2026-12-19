import assert from "node:assert/strict";
import test from "node:test";
import { analyzeClauses, analyzeProgram, compileExceptions, compilePrompt, doctor } from "../src/index.ts";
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

test("a later sentence ending in a comma cannot detach a wrapped exception", () => {
  for (const gap of [" ", "\n", "\r\n"]) {
    const text =
      "Check the affected\nfiles. Do not run full E2E" +
      gap +
      "unless asked. Before editing a file,\nread the guide.";
    const { nodes } = compilePrompt(fixture(text));
    const rule = nodes.find((n) => n.kind === "directive" && n.action === "run full E2E");
    assert.ok(rule?.kind === "directive");
    assert.equal(text.slice(rule.start, rule.end), "Do not run full E2E" + gap + "unless asked.");
    assert.deepEqual(rule.conditions, [{ atom: "asked", positive: false, exception: true }]);
    assert.deepEqual(
      analyzeProgram([rule]).groups[0].decisions.map((d) => d.status),
      ["clear", "gap"],
    );
  }
});

test("a Do Not heading prohibits simple bullets through its subsections", () => {
  const entry = fixture(
    "## Do Not\n\n- Add minor/major changesets\n\n### Releases\n- Publish unless approved.\n- You may publish.\n\n## Release\n- Publish.",
  );
  const { nodes } = compilePrompt(entry);
  const rules = nodes.filter((n) => n.kind === "directive");
  const expected = ["mustNot", "mustNot", "must"];
  assert.deepEqual(
    rules.map((r) => r.norm),
    expected,
  );
  assert.deepEqual(
    analyzeClauses(entry).clauses.map((r) => r.norm),
    expected,
  );
  assert.equal(rules[0].guardSource?.line, entry.source.line);
  assert.equal(rules[1].guardSource?.line, entry.source.line);
  assert.equal(entry.text.slice(rules[0].start, rules[0].end), "Add minor/major changesets");
  assert.equal(rules[1].conditions[0].exception, true);
  assert.equal(
    analyzeProgram(nodes).diagnostics.some((d) => d.code === "logic.conflict"),
    true,
  );
});

test("nested bullets inherit a Do Not heading without leaking into sibling sections", () => {
  const entry = fixture(
    "## Do Not\n- Release shortcuts.\n  - Publish unless approved.\n\n## Release\n- Publish.",
  );
  for (const clauses of [
    compilePrompt(entry).nodes.filter((node) => node.kind === "directive"),
    analyzeClauses(entry).clauses,
  ]) {
    assert.deepEqual(clauses.map(({ norm }) => norm), ["mustNot", "must"]);
    assert.deepEqual(clauses[0].conditions, [
      { atom: "approved", positive: false, exception: true },
    ]);
  }
});

test("binding the exception's pronoun does not turn a prohibited bullet into a command", () => {
  for (const gap of [" ", "\n  ", "\r\n  "]) {
    const bullet = "Publish the report" + gap + "unless asked to publish it.";
    const entry = fixture("## Do Not\n- " + bullet);
    for (const compile of [compilePrompt, compileExceptions]) {
      const rules = compile(entry).nodes.filter((node) => node.kind === "directive");
      assert.equal(rules.length, 1);
      const [rule] = rules;
      assert.equal(rule.norm, "mustNot");
      assert.equal(rule.action, "publish the report");
      assert.equal(entry.text.slice(rule.start, rule.end), bullet);
      assert.deepEqual(rule.conditions, [
        { atom: "asked to publish the report", positive: false, exception: true },
      ]);
    }
  }
});

test("a wrapped prohibition retains its guard or abstains", () => {
  const entry = fixture("## Do Not\n- Publish the report\n  unless approved.");
  const expected = [{ atom: "approved", positive: false, exception: true }];
  assert.deepEqual(analyzeClauses(entry).clauses.map(({ conditions }) => conditions), [expected]);
  assert.deepEqual(compilePrompt(entry).nodes.filter((node) => node.kind === "directive")
    .map(({ conditions }) => conditions), [expected]);
  const ambiguous = fixture(entry.text.replace("approved", "approved or urgent"));
  assert.equal(analyzeClauses(ambiguous).clauses.length, 0);
  assert.equal(compilePrompt(ambiguous).coverage.directive, 0);
  const dependent = fixture("## Do Not\n- Publish the report\n  unless approved, send the draft.");
  assert.equal(analyzeClauses(dependent).clauses.length, 0);
  assert.equal(compilePrompt(dependent).coverage.directive, 0);
});

test("a When to heading names a topic, not an inherited restriction", () => {
  const { nodes } = compilePrompt(
    fixture("## When to ask\nWhen uncertain, ask for clarification."),
  );
  const rule = nodes[1];
  assert.ok(rule.kind === "directive");
  assert.deepEqual(
    rule.conditions.map((c) => c.atom),
    ["uncertain"],
  );
});

test("a gerund with an indefinite object orders two actions", () => {
  const [rule] = compilePrompt(fixture("After implementing any fix, run a test query.")).nodes;
  assert.ok(rule.kind === "directive");
  assert.deepEqual(rule.temporal, { relation: "after", action: "implement any fix", event: false });
});

test("an inline abbreviation cannot truncate a command", () => {
  const text = "Use GitHub (e.g. API, MCP, `gh` CLI, etc) to check membership:";
  for (const node of compilePrompt(fixture(text)).nodes)
    if (node.kind === "directive") assert.match(node.action, /to check membership/);
});
