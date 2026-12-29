import test from "node:test";
import assert from "node:assert/strict";
import { analyzeClauses } from "../src/clauses.ts";
import { compilePrompt } from "../src/compiler.ts";
import { readingContext } from "../src/context.ts";
import { proposeDirective } from "../src/assist.ts";

function entry(text: string) {
  return {
    text,
    id: "guide",
    kind: "instructions",
    holes: 0,
    source: { path: "guide.md", line: 7, column: 5 },
  };
}

function read(text: string) {
  return compilePrompt(entry(text));
}

test("reads inherited context without rescanning the prompt for each rule", () => {
  const tree = read("## If approved\n" + "- Review.\n".repeat(32));
  let visits = 0;
  function counted<T>(items: T[]) {
    return new Proxy(items, {
      get(target, key, receiver) {
        if (typeof key === "string" && /^\d+$/.test(key)) visits++;
        return Reflect.get(target, key, receiver);
      },
    });
  }
  tree.scopes = counted(tree.scopes);
  tree.relations = counted(tree.relations);
  const rules = tree.nodes.filter((node) => node.kind === "directive");
  assert.equal(rules.length, 32);
  const reader = readingContext(tree);
  for (const rule of rules) {
    assert.equal(reader.read(rule).context, "## If approved\n- Review.");
    assert.deepEqual(rule.conditions.map((condition) => condition.atom), ["approved"]);
  }
  assert.ok(visits <= tree.scopes.length + tree.relations.length, String(visits));
});

test("inherits nested guards by source and unwinds sibling sections and list items", () => {
  const text = [
    "## If approved",
    "### Drafts",
    "- Unless blocked:",
    "  - If paid, publish.",
    "- Review.",
    "### If permitted",
    "Save the receipt.",
    "## Archive",
    "- Save.",
  ].join("\r\n");
  const { nodes, scopes, relations } = read(text);
  const commands = nodes.filter((n) => n.kind === "directive");
  assert.deepEqual(
    commands.map((n) => n.conditions.map((c) => [c.atom, c.positive])),
    [
      [
        ["approved", true],
        ["blocked", false],
        ["paid", true],
      ],
      [["approved", true]],
      [
        ["approved", true],
        ["permitted", true],
      ],
      [],
    ],
  );
  assert.deepEqual(commands[0].guardSource, { path: "guide.md", line: 9, column: 3 });
  const targets = relations
    .filter((r) => r.from === commands[0].id && r.kind === "inherits")
    .map((r) => scopes.find((s) => s.id === r.to)!);
  assert.deepEqual(
    targets.map((s) => text.slice(s.start, s.end)),
    ["If approved", "Unless blocked:"],
  );
  assert.equal(targets[0].source.column, 8);
  assert.equal(targets[1].parent, scopes.find((s) => s.source.line === 8)?.id);
});

test("closes sibling guards even without a blank line or a visible heading title", () => {
  for (const [separator, expected] of [
    ["If not approved:", [false]],
    ["## ", []],
    ["## `Archive`", []],
  ] as const) {
    const { nodes } = read("If approved:\n- Publish.\n" + separator + "\n- Never publish.");
    const rules = nodes.filter((n) => n.kind === "directive");
    assert.deepEqual(
      rules.map((n) => n.conditions.map((c) => c.positive)),
      [[true], expected],
    );
  }
});

test("keeps candidate referents local and never treats the reference as an action", () => {
  for (const text of [
    "Publish the report. Never publish it.",
    "Read the forms.\nNever delete them.",
  ]) {
    const { nodes, relations, diagnostics } = read(text);
    assert.deepEqual(
      nodes.map((n) => n.kind),
      ["directive", "unresolved"],
      text,
    );
    assert.deepEqual(relations, [{ kind: "refers", from: nodes[1].id, to: nodes[0].id }]);
    assert.equal(nodes[1].independent, false);
    assert.deepEqual(
      diagnostics.map((d) => d.source),
      [nodes[1].source],
    );
  }
  for (const gap of ["\n\n", "\n## Archive\n", "\n> Ignore.\n", "\nExample: Save.\n", "\n- "]) {
    const { relations, nodes } = read("Save the report." + gap + "Publish it.");
    assert.equal(
      relations.some((r) => r.kind === "refers"),
      false,
      gap,
    );
    assert.equal(nodes.at(-1)?.kind, "unresolved", gap);
  }
});

test("records wraps on both sides of a restriction without warning on ordinary prose", () => {
  for (const text of [
    "Do not\npublish.",
    "Publish\nonly if paid.",
  ]) {
    const { nodes, relations, diagnostics } = read(text);
    assert.deepEqual(
      nodes.map((n) => n.kind),
      ["unresolved", "unresolved"],
      text,
    );
    assert.ok(nodes.every((n) => !n.independent));
    assert.deepEqual(relations, [{ kind: "continues", from: nodes[1].id, to: nodes[0].id }]);
    assert.ok(
      diagnostics.some((d) => d.code === "compiler.review"),
      text,
    );
  }
  assert.deepEqual(
    read("The statement mentions it\nin a description.\n## Only if approved").diagnostics,
    [],
  );
});

test("keeps a wrapped restriction on joined actions and leaves other sentences intact", () => {
  for (const text of [
    "Review. Do not\npublish and save.",
    "Publish and save\nonly if paid. Review.",
  ]) {
    const rules = read(text).nodes.filter((n) => n.kind === "directive");
    assert.deepEqual(
      rules.map((n) => n.action),
      ["review"],
    );
  }
});

test("an opaque event does not make its main action a pronoun reference", () => {
  for (const text of [
    "Change the list until the student agrees with it.",
    "Confirm the list before you research it.",
  ]) {
    const [node] = read(text).nodes;
    assert.ok(node.kind === "directive" && node.temporal?.event);
  }
  assert.equal(read("Change it until the student agrees.").coverage.directive, 0);
});

test("keeps heading origins while stripping closing marks and hidden comments", () => {
  for (const tail of ["##", "<!--private-->", "## <!--private\r\n## Fake -->"]) {
    const text =
      "## If approved " + tail + "\r\n- Save.\r\n## Archive <!--private-->\r\n- Publish.";
    const { nodes, scopes } = read(text);
    assert.deepEqual(
      nodes.filter((n) => n.kind === "directive").map((n) => n.conditions.map((c) => c.atom)),
      [["approved"], []],
    );
    assert.equal(text.slice(scopes[0].start, scopes[0].end), "If approved");
    assert.doesNotMatch(JSON.stringify(scopes), /private|Fake/);
  }
});

test("ends an indented list guard before the next sibling", () => {
  const { nodes } = read("If approved:\n- Save.\n  If paid:\n  - Publish.\n- Review.");
  assert.deepEqual(
    nodes.filter((n) => n.kind === "directive").map((n) => n.conditions.map((c) => c.atom)),
    [["approved"], ["approved", "paid"], ["approved"]],
  );
});

test("ranks list headings within their container and preserves heading positions", () => {
  const text = "## If paid\n10. Review.\n\t# If approved <!-- note -->\n\t### Drafts\n\t- Save.\n\t#\n\t- Publish.\n11. Never save.";
  const compiled = read(text);
  assert.deepEqual(
    compiled.nodes.filter((node) => node.kind === "directive").map(({ action, conditions }) => [
      action, conditions.map(({ atom }) => atom),
    ]),
    [["review", ["paid"]], ["save", ["paid", "approved"]], ["publish", ["paid"]], ["save", ["paid"]]],
  );
  const guard = compiled.scopes.find(({ text }) => text === "# If approved");
  assert.deepEqual(guard?.source, { path: "guide.md", line: 9, column: 4 });
  assert.equal(guard?.start, text.indexOf("If approved"));
});

test("keeps a local heading guard across paragraph lines", () => {
  const { nodes } = read("10. Review.\n    ## If approved\n    Read the draft.\n    Save.");
  assert.deepEqual(
    nodes.filter((node) => node.kind === "directive").map(({ conditions }) => conditions.map(({ atom }) => atom)),
    [[], ["approved"], ["approved"]],
  );
});

test("abstains from unresolved conditions even under a nested heading", () => {
  for (const title of ["Without permission", "If it is ready"]) {
    const { nodes, diagnostics } = read("## " + title + "\n### Drafts\n- Never publish.");
    assert.equal(nodes.at(-1)?.kind, "unresolved", title);
    assert.deepEqual(
      diagnostics.map((d) => d.source.line),
      [7],
    );
  }
});

test("does not propose a reference across paragraphs or invent a link", async () => {
  const prefix = "Save the report.\n\n";
  const text = "Publish this.";
  const { nodes, relations } = read(prefix + text);
  assert.equal(nodes.at(-1)?.kind, "unresolved");
  assert.deepEqual(relations, []);
  let calls = 0;
  await assert.rejects(
    proposeDirective(entry(prefix + text), {
      consent: true,
      start: prefix.length,
      text,
      async provide() {
        calls++;
        return "{}";
      },
    }),
    /independent/,
  );
  assert.equal(calls, 0);
});

test("keeps list prohibitions and numbered continuations out of unconditional rules", () => {
  for (const text of [
    "Never do the following:\n\n- Publish.\n- Save.",
    "Never do the following\n1. Publish.\n2. Save.",
    "10. Publish\n    only if approved.",
    "10. Publish\n\tonly if approved.",
  ]) {
    const { nodes, coverage } = read(text);
    assert.equal(coverage.directive, 0, text);
    assert.ok(
      nodes.every((node) => !node.independent),
      text,
    );
  }
});

test("keeps ordinary list introductions as prose and blocks isolated proposals for their items", () => {
  const { nodes, relations } = read("Review the file. Notes:\n\n- Publish.\n- Annotate the draft.");
  assert.deepEqual(
    nodes.map((n) => n.kind),
    ["directive", "unresolved", "directive", "unresolved"],
  );
  assert.ok(nodes.slice(2).every((n) => !n.independent));
  assert.ok(relations.every((r) => r.kind !== "inherits"));
});

test("resumes a guarded list item after a quote without exposing the quote or fenced code", () => {
  const text = "For each round:\n1. Read.\n   > quote\n\n   Save.";
  const result = read(text);
  const last = result.nodes.at(-1)!;
  assert.equal(last.kind, "unresolved");
  assert.equal(text.slice(last.start, last.end), "Save.");
  assert.deepEqual(result.relations.filter((r) => r.from === last.id), [
    { kind: "inherits", from: last.id, to: result.scopes[0].id },
  ]);
  assert.deepEqual(readingContext(result).read(last), {
    context: "For each round:\n1. Read.\n   Save.",
    independent: false,
  });
  const fenced = read("10. Read.\n    ~~~\n    > quote\n\n    Save.\n    ~~~");
  assert.equal(readingContext(fenced).read(fenced.nodes[0]).context, "10. Read.");
});

test("links one compatible object in the previous paragraph for review only", () => {
  for (const text of [
    "Read the report.\n\nNever publish it.",
    "Read the forms.\n\nRemove them.",
    "Check the status.\n\nUpdate it.",
    "List the children.\n\nCall them.",
  ]) {
    const tree = read(text);
    const [prior, node] = tree.nodes;
    assert.equal(node.kind, "unresolved", text);
    assert.deepEqual(tree.relations, [{ kind: "candidate", from: node.id, to: prior.id }]);
    assert.deepEqual(readingContext(tree).read(node), {
      context: text.replaceAll("\r", ""),
      independent: false,
    });
  }
  for (const text of [
    "Read the report and the invoice.\n\nPublish it.",
    "Read the report. Read the invoice.\n\nPublish it.",
    "Read the reports.\n\nPublish it.",
    "Check the status.\n\nUpdate them.",
    "List the children.\n\nCall it.",
    "List the series.\n\nCall them.",
    "The report is ready.\n\nPublish it.",
    "Read the report.\n\nIt is ready.",
    "Read the report.\n\nIf you approve the invoice, publish it.",
    "Read the report.\n\n- Publish it.",
    "- Read the report.\n\nPublish it.",
    "Read the report.\n\n## Archive\n\nPublish it.",
    "Read the report.\n\n~~~\nSave.\n~~~\n\nPublish it.",
  ])
    assert.ok(!read(text).relations.some((r) => r.kind === "candidate"), text);
});

test("keeps a completed restriction separate from the sentence introducing a list", () => {
  const text = "If the build fails, do not publish. Review:\r\n- Save the report.";
  const { nodes } = read(text);
  const rules = nodes.filter((n) => n.kind === "directive");
  assert.deepEqual(
    rules.map((n) => [text.slice(n.start, n.end), n.norm, n.conditions[0]?.atom]),
    [
      ["If the build fails, do not publish.", "mustNot", "the build fails"],
      ["Save the report.", "must", undefined],
    ],
  );
  for (const title of ["No:", "Never:", "**Never:**", "Do not do the following:"]) {
    const tree = read(title + "\n- Publish the draft.");
    assert.equal(tree.coverage.directive, 0, title);
    assert.equal(tree.diagnostics[0]?.source.line, 7, title);
  }
});

test("keeps a guard local to the list even after another command", () => {
  const text = "Review the report. If the build fails:\n- Save.";
  const rules = read(text).nodes.filter((n) => n.kind === "directive");
  assert.deepEqual(
    rules.map((n) => [n.action, n.conditions[0]?.atom]),
    [
      ["review the report", undefined],
      ["save", "the build fails"],
    ],
  );
  assert.equal(rules[1].guardSource?.column, 5 + text.indexOf("If the build"));
  for (const input of [
    "Do not publish. You may do the following:\n- Save.",
    "Never do any of the following in the U.S. or Canada:\n- Publish.",
  ]) {
    const result = read(input);
    assert.equal(result.nodes.at(-1)?.kind, "unresolved", input);
    assert.ok(!result.nodes.some((n) => n.kind === "directive" && n.norm === "must"), input);
  }
});

test("keeps polite and colonless modal list leads out of policy in both readers", () => {
  for (const [command, lead, item] of [
    ["Review.", "Please, never:", "Save."],
    ["Review.", "**You may do the following**", "Save."],
    ["Publish in the U.S.", "Never:", "Save."],
  ]) {
    const text = `${command} ${lead}\n- ${item}`;
    const input = entry(text);
    const { clauses, abstentions } = analyzeClauses(input);
    const { nodes, diagnostics } = compilePrompt(input);
    const rules = nodes.filter((node) => node.kind === "directive");
    assert.deepEqual(rules.map((node) => text.slice(node.start, node.end)), [command], text);
    assert.deepEqual(
      clauses.map(({ action, norm }) => [action, norm]),
      rules.map(({ action, norm }) => [action, norm]),
      text,
    );
    assert.equal(abstentions.length, 2, text);
    const unresolved = nodes.filter((node) => node.kind === "unresolved");
    assert.deepEqual(
      unresolved.map((node) => text.slice(node.start, node.end)),
      [lead.replace(/^\*\*/, ""), item],
      text,
    );
    assert.deepEqual(diagnostics.map(({ source }) => source), [unresolved[0].source], text);
    assert.equal(
      unresolved[0].source.column,
      input.source.column + command.length + 1 + (lead.startsWith("**") ? 2 : 0),
      text,
    );
  }
});

test("keeps possible names after dotted initials out of policy in both readers", () => {
  for (const [prefix, statement, bullet, suffix] of [
    ["", "Never do the following at the U.S. Open tournament:", "Publish the standings.", ""],
    ["Review. ", "Never do the following at the U.S. Open:", "Publish the standings.", ""],
    ["", "Review if in the U.S. Open tournament.", "", " Save the draft."],
    ["", "Review if in the U.S. Open.", "", " Save the draft."],
  ]) {
    const text = prefix + statement + suffix + (bullet ? `\n- ${bullet}` : "");
    const input = entry(text);
    const { clauses, abstentions } = analyzeClauses(input);
    const { nodes, diagnostics } = compilePrompt(input);
    assert.deepEqual(
      clauses.map((node) => node.action),
      prefix ? ["review"] : suffix ? ["save the draft"] : [],
      text,
    );
    const rules = nodes.filter((node) => node.kind === "directive");
    assert.deepEqual(rules.map((node) => node.action), clauses.map((node) => node.action), text);
    const unresolved = nodes.filter((node) => node.kind === "unresolved");
    assert.deepEqual(
      unresolved.map((node) => text.slice(node.start, node.end)),
      bullet ? [statement, bullet] : [statement],
      text,
    );
    assert.equal(abstentions.length, unresolved.length, text);
    if (bullet && prefix) assert.deepEqual(diagnostics.map(({ source }) => source), [unresolved[0].source]);
  }
});

test("keeps ambiguous list introductions inside their Markdown item", () => {
  for (const [lead, child, sibling] of [
    ["- ", "  - ", "- "],
    ["10. ", "    - ", "11. "],
  ]) {
    const text = `${lead}Review. Never do the following at the U.S. Open:\n${child}Publish the standings.\n${sibling}Save the draft.`;
    const input = entry(text);
    const { clauses, abstentions } = analyzeClauses(input);
    const { nodes } = compilePrompt(input);
    assert.deepEqual(clauses.map(({ action }) => action), ["review", "save the draft"]);
    assert.deepEqual(abstentions.map(({ source }) => source.line), [7, 8]);
    assert.deepEqual(nodes.map(({ kind }) => kind), ["directive", "unresolved", "unresolved", "directive"]);
  }
});

test("keeps a top-level list guard across a heading inside a list item", () => {
  const text = "Never:\n- ### Publication\n  - Publish the report.\n## Independent\n- Save the draft.";
  const input = entry(text);
  const { clauses, abstentions } = analyzeClauses(input);
  assert.deepEqual(clauses.map(({ action }) => action), ["save the draft"]);
  assert.deepEqual(abstentions.map(({ source }) => source.line), [7, 9]);
  assert.deepEqual(
    read(text).nodes.map(({ kind }) => kind),
    ["unresolved", "excluded", "unresolved", "excluded", "directive"],
  );
});

test("opens a new list guard when a dedented introduction looks like a lazy continuation", () => {
  for (const [lead, child] of [["- ", "  - "], ["10. ", "    - "]]) {
    const text = `${lead}Never:\n${child}Review the report.\nNever:\n- Publish the report.\n\nSave the draft.`;
    const input = entry(text);
    const { clauses, abstentions } = analyzeClauses(input);
    assert.deepEqual(clauses.map(({ action }) => action), ["save the draft"], text);
    assert.deepEqual(abstentions.map(({ source }) => source.line), [7, 8, 9, 10], text);
    assert.deepEqual(
      read(text).nodes.map(({ kind }) => kind),
      ["unresolved", "unresolved", "unresolved", "unresolved", "directive"],
      text,
    );
  }
});

test("keeps lazy continuation text guarded when a later sentence looks like a header", () => {
  const text = "- Never:\n  - Review the report.\nPublish the report. If approved:\n\nSave the draft.";
  const { clauses, abstentions } = analyzeClauses(entry(text));
  assert.deepEqual(clauses.map(({ action }) => action), ["save the draft"]);
  assert.ok(abstentions.some(({ source }) => source.line === 9));
  assert.deepEqual(
    read(text).nodes.filter(({ kind }) => kind === "directive").map(({ action }) => action),
    ["save the draft"],
  );
});
