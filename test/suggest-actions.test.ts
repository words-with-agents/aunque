import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { reviewSources, subscriptionReader } from "../src/index.ts";

type Task = { stage: string; passages?: unknown[]; actions?: { id: number; text: string }[] };
const rule = (norm: string, action: string, id = 0) => ({
  id,
  directive: true,
  reading: { norm, action, conditions: [] },
});
const sources = [
  { path: "a.md", text: "Run the unit tests.\nNever execute the test suite.\nDeploy to production." },
];
const readings = [
  rule("must", "run the unit tests", 0),
  rule("mustNot", "execute the test suite", 1),
  rule("must", "deploy to production", 2),
];

/** Answers the reading batches, then the suggestion calls with the given replies. */
function reader(propose: unknown, challenge: unknown = propose, maxCalls = 4) {
  const tasks: Task[] = [];
  return {
    tasks,
    options: {
      ...subscriptionReader("claude", maxCalls),
      countOutputTokens: (s: string) => s.length,
      consent: true as const,
      suggestActions: true,
      provide: async (task: Task) => {
        tasks.push(task);
        if (task.passages) return JSON.stringify(readings.slice(0, task.passages.length));
        return JSON.stringify(task.stage === "propose" ? propose : challenge);
      },
    },
  };
}
const suggest = async (propose: unknown, challenge?: unknown, input = sources, maxCalls?: number) => {
  const { options, tasks } = reader(propose, challenge, maxCalls);
  return { ...(await reviewSources(input, options)), tasks };
};
const pair = [["run the unit tests", "execute the test suite"]];

test("a pair both calls put together is suggested, and passing it back reveals the conflict", async () => {
  const report = await suggest([[0, 1]]);
  assert.deepEqual(report.suggestedActions, pair);
  assert.equal(report.hypothetical.conflicts, 0);
  const [, , propose, challenge] = report.tasks;
  assert.deepEqual(propose.actions, [
    { id: 0, text: "run the unit tests" },
    { id: 1, text: "execute the test suite" },
    { id: 2, text: "deploy to production" },
  ]);
  assert.equal(challenge.stage, "challenge");
  const { options } = reader([]);
  const again = await reviewSources(sources, { ...options, suggestActions: false, sameActions: pair });
  assert.equal(again.hypothetical.conflicts, 1);
  assert.match(again.hypothetical.diagnostics[0].message, /reviewed equivalence/);
  assert.equal("suggestedActions" in again, false);
});

test("only pairs both calls agree on are kept, and a group never grows by chaining", async () => {
  const split = await suggest([[0, 1, 2]], [[0, 1]]);
  assert.deepEqual(split.suggestedActions, pair);
  assert.deepEqual((await suggest([[0, 1]], [[1, 2]])).suggestedActions, []);
  assert.deepEqual((await suggest([[0, 1]], [])).suggestedActions, []);
  assert.deepEqual(
    (await suggest([[0, 1, 2]], [[0, 1, 2]])).suggestedActions,
    [["run the unit tests", "execute the test suite", "deploy to production"]],
  );
});

test("a reply with an unknown id, a repeat, a short list or text is rejected whole", async () => {
  for (const bad of [[[0, 9]], [[0, 1], [1, 2]], [[0, 0]], [[0]], [["run the unit tests", "x"]], { 0: 1 }, [[0, 1.5]]]) {
    const report = await suggest(bad);
    assert.deepEqual(report.suggestedActions, [], JSON.stringify(bad));
    assert.equal(report.trace.at(-1)?.status, "failed");
    assert.equal(report.tasks.length, 3, "a rejected first reply ends the suggestion");
  }
  const second = await suggest([[0, 1]], [[0, 9]]);
  assert.deepEqual(second.suggestedActions, []);
  assert.equal(second.tasks.length, 4);
});

test("actions from two scopes are never grouped", async () => {
  const input = [
    { path: "a.md", text: "Run the unit tests.\nNever execute the test suite." },
    { path: "b.md", text: "Deploy to production.\nPublish the release." },
  ];
  const { options } = reader([]);
  const calls: Task[] = [];
  const run = (reply: unknown) =>
    reviewSources(input, {
      ...options,
      provide: async (task: Task) => {
        calls.push(task);
        return JSON.stringify(
          task.passages
            ? [...readings, rule("must", "publish the release", 3)].slice(0, 4).map((r, id) => ({ ...r, id }))
            : reply,
        );
      },
    });
  assert.deepEqual((await run([[0, 2]])).suggestedActions, []);
  assert.deepEqual((await run([[0, 1]])).suggestedActions, pair);
  assert.deepEqual(calls.find((t) => t.actions)?.scopes, [[0, 1], [2, 3]]);
});

test("a single rule or a single wording needs no call, and the flag is opt in", async () => {
  const one = await suggest([[0, 1]], undefined, [{ path: "a.md", text: "Run the unit tests." }]);
  assert.deepEqual(one.suggestedActions, []);
  assert.equal(one.usage.calls, 2);
  const { options } = reader([[0, 1]]);
  const off = await reviewSources(sources, { ...options, suggestActions: undefined });
  assert.equal("suggestedActions" in off, false);
  assert.equal(off.usage.calls, 2);
});

test("a group the supplied lists already cover is left out", async () => {
  const { options } = reader([[0, 1]]);
  const covered = await reviewSources(sources, { ...options, sameActions: pair });
  assert.deepEqual(covered.suggestedActions, []);
  assert.equal(covered.usage.calls, 4);
  const wider = await reviewSources(sources, {
    ...options,
    provide: async (task: Task) =>
      JSON.stringify(task.passages ? readings : [[0, 1, 2]]),
    sameActions: pair,
  });
  assert.deepEqual(wider.suggestedActions, [[...pair[0], "deploy to production"]]);
});

test("the call budget covers the suggestion and its trace shows what ran out", async () => {
  const report = await suggest([[0, 1]], undefined, sources, 3);
  assert.deepEqual(report.suggestedActions, []);
  assert.equal(report.usage.calls, 2);
  assert.deepEqual(
    report.trace.map((t) => [t.stage, t.status]),
    [["propose", "ok"], ["challenge", "ok"], ["propose", "budget"]],
  );
  const exact = await suggest([[0, 1]], undefined, sources, 4);
  assert.deepEqual(exact.trace.map((t) => t.status), ["ok", "ok", "ok", "ok"]);
});

test("the CLI exposes --suggest-actions through a subscription reader", (t) => {
  const dir = mkdtempSync(join(tmpdir(), "suggest-test-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const mock = `#!/usr/bin/env node
const args=process.argv.slice(2);
if(args.includes("status")){console.log(JSON.stringify({loggedIn:true,authMethod:"claude.ai",apiProvider:"firstParty"}));process.exit(0);}
const data=JSON.parse(require("node:fs").readFileSync(0,"utf8"));
const rules=[["must","run the unit tests"],["mustNot","execute the test suite"]];
const result=JSON.stringify(data.passages?data.passages.map(({id})=>({id,directive:true,reading:{norm:rules[id][0],action:rules[id][1],conditions:[]}})):[[0,1]]);
console.log(JSON.stringify({is_error:false,result,modelUsage:{"claude-haiku-5-5":{inputTokens:5,cacheReadInputTokens:0,cacheCreationInputTokens:0,outputTokens:2}}}));`;
  writeFileSync(join(dir, "claude"), mock, { mode: 0o700 });
  const run = (...flags: string[]) => {
    const result = spawnSync(
      process.execPath,
      ["src/cli.ts", "review", "--reader", "claude", "--consent", ...flags, "-"],
      {
        input: "Run the unit tests.\nNever execute the test suite.",
        encoding: "utf8",
        env: { ...process.env, PATH: dir + ":" + process.env.PATH },
      },
    );
    return { code: result.status, data: JSON.parse(result.stdout) };
  };
  const plain = run();
  assert.equal(plain.code, 0);
  assert.equal("suggestedActions" in plain.data, false);
  const budget = run("--suggest-actions");
  assert.equal(budget.code, 2);
  assert.deepEqual(budget.data.suggestedActions, []);
  const done = run("--suggest-actions", "--max-calls", "4");
  assert.equal(done.code, 0);
  assert.deepEqual(done.data.suggestedActions, pair);
});
