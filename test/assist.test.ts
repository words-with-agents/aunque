import test from "node:test";
import assert from "node:assert/strict";
import { proposeDirective, approveDirective } from "../src/assist.ts";
import { compilePrompt } from "../src/compiler.ts";
import { analyzeConflicts, conflictProof } from "../src/conflicts.ts";

const text = "Only if reviewed, send the draft.";
const source = { path: "private.md", line: 4, column: 1 };
const entry = {
  text: "Read this. " + text + "\nSend the draft.",
  id: "private",
  kind: "prompt",
  source,
  holes: 0,
  branches: [{ source, when: false }],
};
const options = { scope: "approval", rank: 7 };
const reading = {
  norm: "mustNot",
  action: [18, 32],
  conditions: [{ atom: [8, 16], positive: false, exception: false }],
};
const selection = {
  start: entry.text.indexOf(text),
  text,
  consent: true as const,
  provide: async () => JSON.stringify(reading),
};
const approval = { approved: true as const };

test("checks offset action spans before exposing an approvable proposal", async () => {
  for (const [scope, command, action, accepted] of [
    ["archived files", "the folder is locked", "the folder is locked", false],
    ["archived files", "first annotate the folder", "first annotate the folder", false],
    ["archived files", "annotate the folder", "annotate the folder", true],
    ["archived files", "you must checksum the folder", "checksum the folder", true],
    ["urgent changes", "cap adjustments require approval", "cap adjustments require approval", false],
    ["pending cases", "stay requests go to Legal", "stay requests go to Legal", false],
    ["urgent changes", "cap the sticky header itself", "cap the sticky header itself", true],
    ["pending cases", "stay silent", "stay silent", true],
    ["urgent changes", "you must cap adjustments", "cap adjustments", true],
  ] as const) {
    const text = `For ${scope}, ${command}.`;
    const input = { ...entry, text };
    const start = text.indexOf(action);
    const result = proposeDirective(input, {
      ...selection,
      start: 0,
      text,
      provide: async () => JSON.stringify({
        norm: "must",
        action: [start, start + action.length],
        conditions: [{ atom: [4, 4 + scope.length], positive: true, exception: false }],
      }),
    });
    if (accepted) assert.equal(approveDirective(await result, input, approval).action, action);
    else await assert.rejects(result, { message: "Invalid directive proposal." }, text);
  }
});

test("only sends the selected unresolved text and links the reviewed result to the original policy", async () => {
  const calls: unknown[] = [];
  const proposal = await proposeDirective(
    entry,
    {
      ...selection,
      async provide(...args) {
        calls.push(args);
        return JSON.stringify(reading);
      },
    },
    options,
  );
  assert.deepEqual(calls, [[text]]);
  assert.equal(proposal.text, text);
  assert.equal(proposal.action, "send the draft");
  assert.deepEqual(proposal.conditions, [{ atom: "reviewed", positive: false, exception: false }]);
  assert.equal(proposal.norm, "mustNot");
  assert.equal("kind" in proposal, false);
  assert.equal("rank" in proposal, false);
  const approved = approveDirective(proposal, entry, approval, options);
  const existing = compilePrompt(entry, options).nodes.at(-1);
  assert.ok(existing?.kind === "directive");
  assert.equal(approved.scope, options.scope);
  assert.equal(approved.rank, options.rank);
  assert.deepEqual(approved.branches, entry.branches);
  assert.equal(approved.source.column, selection.start + 1);
  assert.equal(approved.end, selection.start + text.length);
  const { groups } = analyzeConflicts([approved, existing]);
  assert.deepEqual(
    groups[0].decisions.map((d) => d.status),
    ["conflict", "clear"],
  );
  assert.doesNotMatch(conflictProof(groups[0]), /private|draft|reviewed/);
});

test("uses the same Spanish action as the compiler and keeps the condition", async () => {
  const text = "Solo si hay permiso, abre la carpeta.";
  const base = { ...entry, text };
  const action = text.indexOf("abre");
  const proposal = await proposeDirective(base, {
    start: 0,
    text,
    consent: true,
    provide: async () =>
      JSON.stringify({
        norm: "mustNot",
        action: [action, text.length - 1],
        conditions: [{ atom: [8, 19], positive: false, exception: false }],
      }),
  });
  assert.equal(proposal.action, "abrir la carpeta");
  const rule = approveDirective(proposal, base, approval);
  assert.deepEqual(rule.conditions, [{ atom: "hay permiso", positive: false, exception: false }]);
});

test("accepts conditional separators in direct offset readings", async () => {
  for (const [text, words, atom, action] of [
    ["Only if reviewed, then send the draft.", "send the draft", "reviewed", "send the draft"],
    [
      "Solo si hay permiso, entonces abre la carpeta.",
      "abre la carpeta",
      "hay permiso",
      "abrir la carpeta",
    ],
  ]) {
    const base = { ...entry, text };
    const span = (quote: string) => [text.indexOf(quote), text.indexOf(quote) + quote.length];
    const proposal = await proposeDirective(base, {
      ...selection,
      start: 0,
      text,
      provide: async () =>
        JSON.stringify({
          norm: "mustNot",
          action: span(words),
          conditions: [{ atom: span(atom), positive: false, exception: false }],
        }),
    });
    const rule = approveDirective(proposal, base, approval);
    assert.equal(rule.norm, "mustNot");
    assert.equal(rule.action, action);
    assert.deepEqual(rule.conditions, [{ atom, positive: false, exception: false }]);
  }
});

test("matches a capitalized domain verb to its compiled action without changing the object", async () => {
  for (const object of ["the release", "Release Candidate"]) {
    const action = `Ship ${object}`;
    const text = `${action} only if approved.`;
    const input = { ...entry, text: `${text} You must ship ${object}.` };
    const atom = text.indexOf("approved");
    const proposal = await proposeDirective(input, {
      start: 0,
      text,
      consent: true,
      provide: async () =>
        JSON.stringify({
          norm: "mustNot",
          action: [0, action.length],
          conditions: [{ atom: [atom, atom + "approved".length], positive: false, exception: false }],
        }),
    });
    assert.equal(proposal.text, text);
    assert.equal(proposal.action, `ship ${object}`);
    const approved = approveDirective(proposal, input, approval);
    const compiled = compilePrompt(input).nodes.at(-1);
    assert.ok(compiled?.kind === "directive");
    const { groups } = analyzeConflicts([approved, compiled]);
    assert.equal(groups.length, 1);
    assert.deepEqual(groups[0].decisions.map(({ status }) => status), ["conflict", "clear"]);
  }
});

test("blocks unresolved timing markers despite repeated spaces without sending the selection", async () => {
  const text = "Solo después  de la revisión, abre la carpeta.";
  let called = false;
  await assert.rejects(
    proposeDirective({ ...entry, text }, {
      start: 0,
      text,
      consent: true,
      provide: async () => {
        called = true;
        const start = text.indexOf("abre");
        return JSON.stringify({ norm: "must", action: [start, text.length - 1], conditions: [] });
      },
    }),
    /Select/,
  );
  assert.equal(called, false);
});

test("rejects unapproved, stale, partial, dynamic, guarded and ineligible selections before sending", async () => {
  let calls = 0;
  const provide = async () => {
    calls++;
    return JSON.stringify(reading);
  };
  for (const [prefix, choice] of [
    ["", "Save the draft."],
    ["", "Would you save the draft?"],
    ["", "Only if reviewed, send {{ data.draft }}."],
    ["", "Only after review, save the draft."],
    ["", "Only if reviewed, " + "x".repeat(4096)],
    ["If approved:\n- ", text],
    ["If approved or signed:\n- ", text],
    ["> ", text],
    ["~~~\n", text],
  ]) {
    await assert.rejects(
      proposeDirective(
        { ...entry, text: prefix + choice },
        {
          ...selection,
          start: prefix.length,
          text: choice,
          provide,
        },
      ),
      /Select/,
    );
  }
  for (const change of [
    { consent: false },
    { consent: 1 },
    { start: 1 },
    { text: "Only if reviewed," },
    { text: text + "\nSend the draft." },
  ]) {
    // @ts-expect-error Also check JavaScript callers without the literal consent flag.
    await assert.rejects(proposeDirective(entry, { ...selection, ...change, provide }), /Select/);
  }
  assert.equal(calls, 0);
});

test("rejects malformed or unfaithful readings and conceals provider errors", async () => {
  const [condition] = reading.conditions;
  for (const raw of [
    "",
    "private",
    " ".repeat(4096) + JSON.stringify(reading),
    JSON.stringify(reading).replace('{"norm"', '{"norm":"may","norm"'),
    ...[
      { rank: 1 },
      { branches: [] },
      { scope: "private" },
      { source },
      { norm: "mustnt" },
      { norm: "must" },
      { action: "private" },
      { action: [-1, 4] },
      { action: [0, 80] },
      { action: [0.5, 4] },
      { action: [22, 22] },
      { action: [18, 21] },
      { action: [18, 22] },
      { action: [18, 33] },
      { action: [18, 32, 1] },
      { action: [8, 16] },
      { conditions: null },
      { conditions: [] },
      { conditions: [{ ...condition, positive: true }] },
      { conditions: [{ ...condition, exception: true }] },
      { conditions: Array(9).fill(condition) },
      ...[{ positive: 1 }, { exception: "true" }, { extra: "private" }, { atom: [7, 16] }].map(
        (c) => ({
          conditions: [{ ...condition, ...c }],
        }),
      ),
    ].map((delta) => JSON.stringify({ ...reading, ...delta })),
  ]) {
    await assert.rejects(proposeDirective(entry, { ...selection, provide: async () => raw }), {
      message: "Invalid directive proposal.",
    });
  }
  await assert.rejects(
    proposeDirective(entry, {
      ...selection,
      provide: async () => {
        throw new Error("private");
      },
    }),
    { message: "Invalid directive proposal." },
  );
});

test("binds approval to a single immutable proposal and exact context across the async call", async () => {
  const current = structuredClone(entry);
  const proposal = await proposeDirective(
    current,
    {
      ...selection,
      async provide() {
        current.text += "\nWait.";
        return JSON.stringify(reading);
      },
    },
    options,
  );
  assert.equal(Reflect.set(proposal, "norm", "may"), false);
  assert.equal(Reflect.set(proposal.conditions[0], "positive", true), false);
  assert.equal(Reflect.set(proposal.conditions, 0, {}), false);
  for (const changed of [
    current,
    { ...entry, id: "elsewhere" },
    { ...entry, source: { ...source, line: 8 } },
    { ...entry, branches: [{ source, when: true }] },
  ])
    assert.throws(() => approveDirective(proposal, changed, approval, options), /Approval/);
  for (const changed of [
    { ...options, rank: 2 },
    { ...options, scope: "elsewhere" },
  ])
    assert.throws(() => approveDirective(proposal, entry, approval, changed), /Approval/);
  assert.throws(() => approveDirective({ ...proposal }, entry, approval, options), /Approval/);
  // @ts-expect-error JavaScript callers must explicitly approve.
  assert.throws(() => approveDirective(proposal, entry, { approved: false }, options), /Approval/);
  assert.equal(approveDirective(proposal, entry, approval, options).norm, "mustNot");
  assert.throws(() => approveDirective(proposal, entry, approval, options), /Approval/);
});
