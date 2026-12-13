import assert from "node:assert/strict";
import test from "node:test";
import {
  analyzeProgram,
  analyzeSequences,
  compileExceptions,
  compilePrompt,
  compileSequences,
  doctor,
} from "../src/index.ts";

const ban = "Never publish the draft.";
const exception = "This rule does not apply when approved.";
const order = "If approved, publish the draft.";
const entry = (text: string) => ({
  text,
  id: "private-sample",
  kind: "instructions",
  source: { path: "private-sample.md", line: 4, column: 7 },
  holes: 0,
});

test("a separate exception suspends the ban without granting permission", () => {
  for (const gap of [" ", "\r\n"]) {
    const input = entry(ban + gap + exception);
    const { nodes, exceptions } = compileExceptions(input, { scope: "review", rank: 3 });
    assert.equal(exceptions.length, 1);
    const [{ rule, exception: note, condition }] = exceptions;
    assert.equal(input.text.slice(rule.start, rule.end), ban);
    assert.equal(input.text.slice(note.start, note.end), exception);
    assert.equal(rule.scope, "review");
    assert.equal(rule.rank, 3);
    assert.deepEqual(rule.conditions, [condition]);
    assert.deepEqual(condition, { atom: "approved", positive: false, exception: true });
    const [group] = analyzeProgram(nodes).groups;
    assert.deepEqual(
      group.decisions.map((d) => d.status),
      ["clear", "gap"],
    );
    assert.equal(group.policy.rules[0].norm, "mustNot");
  }
});

test("retains the cited limit for a later sequence check", () => {
  const limit = "Load Ada at most once per pass.";
  const text = "Save. " + limit + " " + exception;
  const input = entry(text);
  const [{ rule, exception: note, condition }] = compileExceptions(input).exceptions;
  const [cap] = compileSequences(input, {}, [{ rule, exception: note, condition }]);
  assert.deepEqual(cap.conditions, [condition]);
  assert.equal(rule.start, text.indexOf(limit));
  assert.equal(note.start, text.indexOf(exception));
  assert.equal(condition.positive, false);
});

test("keeps the first condition and negates a negative exception", () => {
  const input = entry("If requested, publish the draft. This rule does not apply if not approved.");
  const [{ rule }] = compileExceptions(input).exceptions;
  assert.deepEqual(rule.conditions, [
    { atom: "requested", positive: true, exception: false },
    { atom: "approved", positive: true, exception: true },
  ]);
  assert.equal(compilePrompt(input).nodes[0].kind, "directive");
  assert.equal(analyzeProgram(compilePrompt(input).nodes).groups[0].atoms.length, 1);
});

test("Doctor explains both locations only in semantic mode", () => {
  const text = [ban, exception, order].join("\n");
  const files = [{ path: entry(text).source.path, text }];
  const baseline = doctor(files);
  assert.ok(baseline.diagnostics.some((d) => d.code === "logic.conflict"));
  const report = doctor(files, { semantics: {} });
  assert.deepEqual(report.coverage, baseline.coverage);
  assert.ok(!report.diagnostics.some((d) => d.code === "logic.conflict"));
  const note = report.diagnostics.find((d) => d.code === "semantic.exception");
  assert.deepEqual(note?.source, { file: 1, line: 2, column: 1 });
  assert.deepEqual(note?.related, { file: 1, line: 1, column: 1 });
  assert.doesNotMatch(JSON.stringify(report), /private-sample|approved|publish the draft/i);
  const inverse = doctor([{ ...files[0], text: text.replace("If approved", "Unless approved") }], {
    semantics: {},
  });
  assert.ok(inverse.diagnostics.some((d) => d.code === "logic.conflict"));
});

test("ambiguous targets and unsupported conditions trigger a warning", () => {
  for (const text of [
    ban + "\n\n" + exception,
    ban + "\n## Others\n" + exception,
    "- " + ban + "\n- " + exception,
    "Save the draft and publish the draft. " + exception,
    ban + " This rule does not apply when approved and tested or waived.",
    ban + " This rule does not apply when approved?",
    ban + " This rule does not apply when it is approved.",
    ban + " This rule does not apply when they agree.",
    ban + " This rule does not apply when approved unless paused.",
  ]) {
    const result = compileExceptions(entry(text));
    assert.deepEqual(result.exceptions, [], text);
    assert.ok(
      result.diagnostics.some((d) => d.code === "semantic.unboundException"),
      text,
    );
  }
  for (const text of [
    "For example:\n" + ban + "\n" + exception,
    "## Examples\n" + ban + "\n" + exception,
    ban + "\n`" + exception + "`",
    ban + " This rule does not apply when {{approved}}.",
    ban + " " + exception + "\nLoad {{name}}.",
  ])
    assert.deepEqual(compileExceptions(entry(text)).exceptions, [], text);
  const input = entry(ban + " " + exception);
  for (const change of [{ holes: 1 }, { branches: [{ source: input.source, when: true }] }])
    assert.deepEqual(compileExceptions({ ...input, ...change }).exceptions, []);
});

test("an included exception cannot narrow the surrounding prompt", () => {
  const report = doctor(
    [
      {
        path: ".agents/prompts.md",
        text: "## main\n" + ban + "\n@./prompts/more.md#note\n" + order,
      },
      { path: ".agents/prompts/more.md", text: "## note\n" + exception },
    ],
    { semantics: {} },
  );
  assert.ok(report.diagnostics.some((d) => d.code === "logic.conflict"));
  assert.ok(!report.diagnostics.some((d) => d.code === "semantic.exception"));
});

test("semantic mode excludes the whole example and resumes at actual instructions", () => {
  const example = ["For example:", ban, exception, ""].join("\n");
  const input = entry(example + "\n" + order);
  assert.equal(compilePrompt(input).coverage.directive, 2);
  assert.equal(compileExceptions(input).coverage.directive, 1);
  const resumed = compileExceptions(entry(example + "\n## Rules\n" + ban + "\n" + order));
  const conflicts = analyzeProgram(resumed.nodes).diagnostics.filter(
    (d) => d.code === "logic.conflict",
  );
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].source.line, input.source.line + 5);
});

test("does not detach an exception from its list item's remaining restrictions", () => {
  const bullet = "- " + ban + " " + exception;
  for (const tail of ["  Unless revoked.", "  - except when blocked."]) {
    const input = entry([bullet, tail, order].join("\n"));
    const result = compileExceptions(input);
    assert.deepEqual(result.exceptions, []);
    assert.ok(analyzeProgram(result.nodes).diagnostics.some((d) => d.code === "logic.conflict"));
  }
  assert.equal(compileExceptions(entry(bullet)).exceptions.length, 1);
});

test("keeps a heading and a separate exception outside the prerequisite alternatives", () => {
  const input = entry(
    "## If online\r\nPublish the draft only if approved and not blocked.\r\nThis rule does not apply when waived.",
  );
  const { nodes, exceptions } = compileExceptions(input);
  assert.equal(exceptions.length, 1);
  const [{ rule }] = exceptions;
  const text = input.text.slice(rule.start, rule.end);
  assert.equal(rule.norm, "mustNot");
  assert.deepEqual(
    rule.conditions.map((c) => c.atom),
    ["online", "approved", "blocked", "waived"],
  );
  assert.deepEqual(
    rule.conditions.map((c) => c.anyOf),
    [undefined, 0, 0, undefined],
  );
  assert.deepEqual(
    rule.conditions.slice(1, 3).map((c) => text.slice(c.start, c.end)),
    ["approved", "not blocked"],
  );
  const [group] = analyzeProgram(nodes).groups;
  assert.deepEqual(group.policy.rules[0].cases, ["1", "5", "7"]);
});

test("leaves ambiguous and context-dependent prerequisites for review", () => {
  const command = "Only if ready, publish.";
  for (const text of [
    "## Examples\n" + command,
    "For example:\n" + command,
    "If approved or signed:\n- " + command,
    "- " + command + "\n  - except when delayed.",
    "Only if ready, publish it.",
    "You may publish only when ready.",
    "Only if ready or signed and approved, publish.",
    command + "\n{{draft}}",
  ])
    assert.equal(compileExceptions(entry(text)).coverage.directive, 0, text);
  const input = entry(command);
  assert.equal(compileExceptions({ ...input, holes: 1 }).coverage.directive, 0);
  assert.equal(
    compileExceptions({ ...input, branches: [{ source: input.source, when: true }] }).coverage
      .directive,
    0,
  );
});

test("negates the complete exception independently of a compound prerequisite", () => {
  const input = entry(
    "Publish only when signed and reviewed.\r\nThis rule does not apply when approved and tested.",
  );
  const { nodes, exceptions } = compileExceptions(input);
  const [{ rule, conditions }] = exceptions;
  assert.equal(conditions.length, 2);
  assert.notEqual(rule.conditions[0].anyOf, conditions[0].anyOf);
  assert.deepEqual(
    rule.conditions
      .slice(2)
      .map((c) => input.text.slice(rule.start + c.start!, rule.start + c.end!)),
    ["approved", "tested"],
  );
  const [group] = analyzeProgram(nodes).groups;
  for (const [i, decision] of group.decisions.entries()) {
    const allowed = (i & 3) === 3 || (i & 12) === 12;
    assert.equal(decision.status, allowed ? "gap" : "clear", String(i));
  }
  const lines = [
    "Publish only when signed and reviewed.",
    "This rule does not apply when urgent or waived.",
    "If urgent, publish.",
  ];
  const report = doctor([{ path: "secret.md", text: lines.join("\n") }], { semantics: {} });
  assert.deepEqual(
    report.diagnostics.map((d) => d.code),
    ["semantic.exception"],
  );
  assert.doesNotMatch(JSON.stringify(report), /secret|urgent|waived|signed|reviewed/);
});

test("keeps compound conditions and their offsets with horizontal whitespace", () => {
  const text = [
    "Publish only\tif  approved and\t signed.",
    "This rule  does not apply  when\turgent  or waived.",
    "If approved, publish.",
  ].join("\r\n");
  const [{ rule }] = compileExceptions(entry(text)).exceptions;
  assert.deepEqual(
    rule.conditions.map(({ start, end }) => text.slice(rule.start + start!, rule.start + end!)),
    ["approved", "signed", "urgent", "waived"],
  );
  const report = doctor([{ path: "guide.md", text }], { semantics: {} });
  const conflict = report.diagnostics.find(({ code }) => code === "logic.conflict");
  assert.deepEqual(conflict?.witness?.values, [true, false, false, false]);
  assert.ok(report.diagnostics.some(({ code }) => code === "semantic.exception"));
});

test("spacing before when does not create a false conflict", () => {
  for (const gap of ["  ", "\t"]) {
    const text = `Never publish. This rule does not apply${gap}when urgent or waived. If urgent, publish.`;
    const report = doctor([{ path: "guide.md", text }], { semantics: {} });
    assert.deepEqual(report.diagnostics.map(({ code }) => code), ["semantic.exception"]);
  }
});

test("leaves a clear target unresolved when its exception has no condition", () => {
  const text = "Publish.\nThis rule does not apply when.\nNever publish.";
  const report = doctor([{ path: "guide.md", text }], { semantics: {} });
  assert.deepEqual(report.diagnostics.map(({ code }) => code), ["semantic.unboundException"]);
  assert.equal(report.coverage.directive, 1);
});

test("keeps all terms when two separate exceptions constrain one repetition", () => {
  const input = entry(
    [
      "Load Ada at most once per pass.",
      "Load Ada once in pass A.",
      "This rule does not apply\twhen approved and tested.",
      "Load Ada again in pass A.",
      "This rule does not apply\twhen urgent and waived.",
    ].join("\n"),
  );
  const events = compileSequences(input);
  const [group] = analyzeSequences(events).groups;
  assert.deepEqual(group.atoms, ["approved", "tested", "urgent", "waived"]);
  for (const [i, d] of group.decisions.entries()) {
    const waived = (i & 3) === 3 || (i & 12) === 12;
    assert.equal(d.status, waived ? "clear" : "conflict", String(i));
  }
});

test("an unreadable exception with a clear target leaves the target unresolved", () => {
  const note = "This rule does not apply when urgent and signed or waived.";
  for (const [first, last] of [
    [ban, order],
    ["Load Ada at most once per pass.", "Load Ada twice in pass A."],
  ]) {
    const text = [first, note, last].join("\n");
    const result = compileExceptions(entry(text));
    assert.equal(result.nodes[0].kind, "unresolved");
    assert.equal(result.coverage.directive, 1);
    assert.equal(result.coverage.unresolved, 2);
    assert.ok(!compileSequences(entry(text)).some((e) => e.start === 0));
    const report = doctor([{ path: "secret.md", text }], { semantics: {} });
    assert.ok(report.diagnostics.some((d) => d.code === "semantic.unboundException"));
    assert.ok(!report.diagnostics.some((d) => /conflict|conditional/i.test(d.code)));
  }
});

test("formatted exceptions cannot leave an unconditional conflict behind", () => {
  const prerequisite = "Publish the draft only when the editor has approved the final copy.";
  for (const note of [
    " **This rule does not apply when waived.**",
    " **This rule** does not apply when waived.",
    " *This rule does not apply when waived.*",
    " _This rule does not apply when waived._",
    " __This rule does not apply when waived.__",
    " This rule **does not apply** when waived.",
    " This **rule** does not apply when waived.",
    " This  rule does not apply when waived.",
    "\n- This rule does not apply when waived.",
    "\n• This rule does not apply when waived.",
    "\r\n  - [ ] **This rule does not apply when waived.**",
    "\n<!-- note -->\nThis rule does not apply when waived.",
  ]) {
    const text = prerequisite + note + "\nIf waived, publish the draft.";
    const report = doctor([{ path: "review.md", text }], { semantics: {} });
    assert.ok(!report.diagnostics.some((d) => d.code === "logic.conflict"), note);
    assert.ok(
      report.diagnostics.some(
        (d) => d.code === "semantic.unboundException" || d.code === "semantic.exception",
      ),
    );
  }
});

test("binds an adjacent exception after a bold rule without shifting its citation", () => {
  const text = `**${ban}**\n${exception}\n${order}`;
  const result = compileExceptions(entry(text));
  assert.equal(result.exceptions.length, 1);
  assert.equal(result.exceptions[0].rule.source.column, 9);
  assert.equal(result.exceptions[0].exception.start, text.indexOf(exception));
  const report = doctor([{ path: "review.md", text }], { semantics: {} });
  assert.ok(!report.diagnostics.some((diagnostic) => diagnostic.code === "logic.conflict"));
});

test("emphasis only identifies a possible exception and never changes citation offsets", () => {
  const cap = "Load Ada at most once per pass.";
  const note = "This **rule** does not apply when approved.";
  const input = entry(cap + " " + note);
  const compiled = compileExceptions(input);
  assert.ok(compiled.uncertain.has(0));
  const cite = compiled.diagnostics.find((d) => d.code === "semantic.unboundException")!;
  assert.equal(cite.source.column, input.source.column + cap.length + 1);
  assert.equal(compileSequences(input).length, 0);
  for (const suffix of [" `" + note + "`", "\n> " + note, "\n## Examples\n" + note]) {
    const result = compileExceptions(entry(cap + suffix));
    assert.equal(result.nodes[0].kind, "directive", suffix);
    assert.equal(result.uncertain.size, 0);
    assert.ok(!result.diagnostics.some((d) => d.code === "semantic.unboundException"));
  }
});
