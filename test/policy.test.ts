import assert from "node:assert/strict";
import { test } from "node:test";
import { compilePrompt } from "../src/compiler.ts";
import type { Branch } from "../src/catalog.ts";
import { spawnSync } from "node:child_process";
import { conflictProof } from "../src/conflicts.ts";
import { analyzeProgram, cycleProof } from "../src/policy.ts";

function read(text: string, rank = 0, scope = "guide", branches: Branch[] = []) {
  return compilePrompt(
    {
      id: "guide",
      kind: "prompt",
      text,
      source: { path: "guide.md", line: 2, column: 1 },
      holes: 0,
      branches,
    },
    { scope, rank },
  ).nodes;
}

const first = "Before publishing the private_marker, review the private_marker.";
const reverse = "Before reviewing the private_marker, publish the private_marker.";

function nested(approved: boolean, paid: boolean) {
  return `## If ${approved ? "" : "not "}approved
### If ${paid ? "" : "not "}paid
`;
}

function nestedProgram(approved: boolean, paid: boolean) {
  return analyzeProgram(
    read(
      nested(true, false) +
        "- Save.\n- " +
        first +
        "\n" +
        nested(approved, paid) +
        "- Never save.\n- " +
        reverse,
    ),
  );
}

test("conflicts and order cycles require both inherited guards to overlap", () => {
  for (const approved of [false, true]) {
    for (const paid of [false, true]) {
      const result = nestedProgram(approved, paid);
      assert.deepEqual(
        result.diagnostics.map((d) => d.code),
        approved && !paid ? ["logic.conflict", "logic.cycle"] : [],
      );
    }
  }
});

test("an order cycle requires the same actions, objects and scope", () => {
  const program = analyzeProgram(read(first + "\n" + reverse));
  assert.deepEqual(
    program.diagnostics.map((d) => d.code),
    ["logic.cycle"],
  );
  assert.equal(program.diagnostics[0].source.line, 2);
  assert.equal(program.diagnostics[0].related?.line, 3);
  assert.deepEqual(
    program.cycles[0].steps.map((s) => s.node),
    [0, 1],
  );
  assert.doesNotMatch(JSON.stringify(program), /private_marker|publish|review/);
  assert.deepEqual(program.indices, [0, 1]);
  for (const nodes of [
    read(first),
    read(first + " " + reverse.replace("publish the private_marker", "publish the invoice")),
    [...read(first), ...read(reverse, 0, "other")],
    [...read(first), ...read(reverse, 1)],
    [...read(first), ...read(reverse), ...read("Never publish the private_marker.", 1)],
  ])
    assert.deepEqual(analyzeProgram(nodes).diagnostics, []);
});

test("uses one assignment across all edges, including conditional exceptions and priority", () => {
  const opposite = read(
    "If approved, before saving, review. If not approved, before reviewing, save.",
  );
  assert.equal(opposite.filter((n) => n.kind === "directive").length, 2);
  assert.deepEqual(analyzeProgram(opposite).diagnostics, []);
  const commands = read(
    "If approved, before saving, review. After publishing, save. After reviewing, publish.",
  );
  assert.deepEqual(analyzeProgram(commands).diagnostics, []);
  const cycle = read(
    "If approved, before saving, review. After saving, publish. After publishing, review.",
  );
  const result = analyzeProgram([...cycle, ...read("Never save unless ready.", 1)]);
  assert.deepEqual(result.cycles[0].values, [true, true]);
  assert.equal(result.cycles[0].steps.length, 3);
  assert.deepEqual(analyzeProgram([...cycle, ...read("If approved, never save.", 1)]).cycles, []);
  const spanish = read(
    "Antes de publicar el informe, revisa el informe. Después de publicar el informe, revisa el informe.",
  );
  assert.equal(analyzeProgram(spanish).cycles.length, 1);
});

test("code branches are scoped by the full condition location in both analyses", () => {
  const source = { path: "branch.ts", line: 4, column: 7 };
  for (const [a, b, code] of [
    [first, reverse, "logic.cycle"],
    ["Save.", "Never save.", "logic.conflict"],
  ]) {
    const lhs = read(a, 0, "guide", [{ source, when: true }]);
    const inspect = (other: typeof source) =>
      analyzeProgram([...lhs, ...read(b, 0, "guide", [{ source: other, when: false }])]);
    assert.deepEqual(inspect(source).diagnostics, []);
    for (const change of [{ path: "elsewhere.ts" }, { line: 5 }, { column: 8 }]) {
      const result = inspect({ ...source, ...change });
      assert.equal(result.diagnostics[0].code, code);
      if (code === "logic.cycle") assert.deepEqual(result.cycles[0].values, [true, false]);
    }
  }
});

test("keeps qualified and opaque instructions out of absolute conflicts", () => {
  const result = analyzeProgram(
    read(
      "No publiques hasta que pase la revisión. Publica. After approval, you may publish. Never publish. Do not review before publishing.",
    ),
  );
  assert.deepEqual(
    result.diagnostics.map((d) => d.code),
    Array(3).fill("logic.temporal"),
  );
  assert.deepEqual(result.indices, [1, 3]);
  assert.equal(result.groups.length, 2);
  assert.equal(result.cycles.length, 0);
  assert.deepEqual(
    analyzeProgram([...read("Save."), ...read("Never save.", 2)]).groups[0].decisions[0].suppressed,
    ["0"],
  );
});

test("checks strict timed commands for conflicts without requiring their reference", () => {
  const result = analyzeProgram(
    read("Publish the private_marker.\n" + first + "\nNever review the private_marker."),
  );
  assert.deepEqual(result.diagnostics.map(({ code }) => code), ["logic.conflict"]);
  assert.equal(result.diagnostics[0].source.line, 3);
  assert.equal(result.diagnostics[0].related?.line, 4);
  assert.deepEqual(
    analyzeProgram(read(first + " Never publish the private_marker.")).diagnostics,
    [],
  );
  assert.deepEqual(
    analyzeProgram(read(first + " After saving, review the private_marker.")).diagnostics,
    [],
  );
  assert.deepEqual(
    analyzeProgram(read(first + " " + first)).diagnostics.map(({ code }) => code),
    ["logic.duplicate"],
  );
});

test("applies guards, branches, scope and priority to mixed conflicts", () => {
  const timed = "If ready, before saving, review.";
  const ban = "If ready, never review.";
  const result = analyzeProgram(read(timed + " " + ban));
  assert.deepEqual(result.diagnostics.map(({ code }) => code), ["logic.conflict"]);
  assert.ok("witness" in result.diagnostics[0]);
  assert.deepEqual(result.diagnostics[0].witness?.values, [true]);
  const source = { path: "guide.md", line: 1, column: 1 };
  for (const nodes of [
    read(timed + " If not ready, never review."),
    [...read(timed), ...read(ban, 1)],
    [...read(timed, 1), ...read(ban)],
    [...read(timed), ...read(ban, 0, "other")],
    [
      ...read(timed, 0, "guide", [{ source, when: true }]),
      ...read(ban, 0, "guide", [{ source, when: false }]),
    ],
  ])
    assert.deepEqual(analyzeProgram(nodes).diagnostics, []);
});

test("reports the search limit rather than silently dropping guards", () => {
  const many = Array.from({ length: 9 }, (_, i) =>
    read("If status" + i + ", before saving, review."),
  ).flat();
  for (const nodes of [many, Array(257).fill(read(first)[0])]) {
    assert.equal(analyzeProgram(nodes).diagnostics[0].code, "logic.limit");
  }
});

test(
  "Lean checks guards, blockers, order and ordinary policy decisions",
  { skip: !process.env.LEAN },
  () => {
    const program = analyzeProgram([
      ...read("If ready, before publishing the private_marker, review the private_marker."),
      ...read(reverse),
      ...read("If blocked, never publish the private_marker.", 1),
      ...read("Before reading, save. Never save."),
    ]);
    const [cycle] = program.cycles;
    assert.deepEqual(cycle.values, [true, false]);
    const check = (input: string, expected: number) => {
      assert.doesNotMatch(input, /private_marker|ready|blocked|guide|publish/);
      const result = spawnSync(process.env.LEAN!, ["--stdin"], {
        input,
        encoding: "utf8",
        timeout: 120000,
      });
      assert.equal(result.status, expected, result.stdout + result.stderr);
      return result.stdout;
    };
    check(conflictProof(program.groups.find((g) => g.decisions[0].status === "conflict")!), 0);
    check(cycleProof(cycle), 0);
    for (const values of [
      [false, false],
      [true, true],
    ]) {
      const proof = cycleProof({ ...cycle, values });
      assert.match(check(proof, 1), /decide/);
    }
    const [inherited] = nestedProgram(true, false).cycles;
    assert.deepEqual(inherited.values, [true, false]);
    check(cycleProof(inherited), 0);
    assert.match(check(cycleProof({ ...inherited, values: [false, false] }), 1), /decide/);
    const broken = structuredClone(cycle);
    broken.steps.at(-1)!.to = 42;
    assert.match(check(cycleProof(broken), 1), /mismatch|failed/i);
  },
);

test("matches all six schedules for three actions under either value of one guard", () => {
  const actions = ["save", "publish", "review"];
  const schedules = ["012", "021", "102", "120", "201", "210"];
  const arrows = actions.flatMap((_, a) => actions.flatMap((_, b) => (a === b ? [] : [{ a, b }])));
  const rule = read(first).find((node) => node.kind === "directive")!;
  // Each arrow is absent, guarded, inversely guarded or unconditional.
  for (let mask = 0; mask < 4 ** arrows.length; mask++) {
    const edges = arrows
      .map(({ a, b }, i) => ({ a, b, guard: (mask >> (2 * i)) & 3 }))
      .filter(({ guard }) => guard);
    const impossible = [1, 2].some((value) =>
      schedules.every((order) =>
        edges.some(
          ({ a, b, guard }) => guard & value && order.indexOf(String(a)) > order.indexOf(String(b)),
        ),
      ),
    );
    const nodes = edges.map(({ a, b, guard }) => ({
      ...rule,
      action: actions[a],
      temporal: { relation: "before" as const, action: actions[b], event: false },
      conditions: guard === 3 ? [] : [{ atom: "ready", positive: guard === 1, exception: false }],
    }));
    assert.equal(analyzeProgram(nodes).cycles.length > 0, impossible, String(mask));
  }
});
