import assert from "node:assert/strict";
import test from "node:test";
import { readPlan } from "../src/protocol.ts";
import {
  createReadingRuntime,
  type ReadingRuntimeOptions,
  type RuntimeTask,
} from "../src/runtime.ts";

const response = '{"checks":["scope"]}';
const task: RuntimeTask = { stage: "plan", instructions: "Choose checks.", text: "private draft" };
const options: ReadingRuntimeOptions = {
  models: {
    plan: "planner",
    classify: "small",
    escalate: "expert",
    propose: "expert",
    challenge: "reviewer",
  },
  countTokens: (text) => text.length,
  maxCalls: 2,
  maxTokens: 1000,
  maxOutputTokens: 40,
  provide: async () => response,
};
const input = JSON.stringify(task).length;

test("holds calls and output before invoking a reader, then releases unused tokens", async () => {
  const maxTokens = 2 * input + response.length + 40;
  const runtime = createReadingRuntime({
    ...options,
    maxTokens,
    async provide(payload, limits) {
      assert.deepEqual(payload, task);
      assert.deepEqual(limits, { model: "planner", maxOutputTokens: 40 });
      return response;
    },
  });
  const first = runtime.dispatch(task, readPlan);
  assert.deepEqual(runtime.usage, { calls: 1, tokens: input + 40 });
  assert.equal((await runtime.dispatch(task, readPlan)).status, "budget");
  assert.deepEqual(await first, { status: "ok", value: ["scope"] });
  for (const reserve of [{ calls: 1 }, { tokens: 1 }])
    assert.equal((await runtime.dispatch(task, readPlan, reserve)).status, "budget");
  assert.equal((await runtime.dispatch(task, readPlan)).status, "ok");
  assert.deepEqual(runtime.usage, { calls: 2, tokens: 2 * (input + response.length) });
});

test("uses per-stage models, output caps and actual reported usage", async () => {
  const limits = { plan: 25, classify: 30, escalate: 35, propose: 45, challenge: 50 };
  const runtime = createReadingRuntime({
    ...options,
    maxCalls: 5,
    maxOutputTokens: limits,
    async provide({ stage }, { model, maxOutputTokens }) {
      assert.equal(model, options.models[stage]);
      assert.equal(maxOutputTokens, limits[stage]);
      return { text: response, usage: { input: 20, output: 6 } };
    },
  });
  for (const stage of ["plan", "classify", "escalate", "propose", "challenge"] as const)
    assert.equal((await runtime.dispatch({ ...task, stage }, readPlan)).status, "ok");
  assert.deepEqual(runtime.usage, { calls: 5, tokens: 130 });
  assert(runtime.trace.every((event) => event.accounting === "reported"));
  assert.equal((await runtime.dispatch(task, readPlan)).status, "budget");
});

test("rejects invalid limits before a call and never exposes tokenizer failures", async () => {
  let calls = 0;
  const provide = async () => {
    calls++;
    return response;
  };
  for (const value of [-1, 0.1, Infinity, NaN, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => createReadingRuntime({ ...options, maxTokens: value }));
    assert.throws(() => createReadingRuntime({ ...options, maxCalls: value }));
    const scheduler = createReadingRuntime({ ...options, provide, countTokens: () => value });
    await assert.rejects(scheduler.dispatch(task, readPlan, { calls: value }));
    await assert.rejects(scheduler.dispatch(task, readPlan, { tokens: value }));
    assert.equal((await scheduler.dispatch(task, readPlan)).status, "failed");
  }
  assert.throws(() => createReadingRuntime({ ...options, maxOutputTokens: 0 }));
  const runtime = createReadingRuntime({
    ...options,
    provide,
    countTokens: () => {
      throw Error("private input");
    },
  });
  assert.deepEqual(await runtime.dispatch(task, readPlan), { status: "failed" });
  assert.equal(calls, 0);
});

test("charges the entire reservation on adapter errors and malformed usage", async () => {
  for (const provide of [
    async () => {
      throw Error("private provider failure");
    },
    async () => ({ text: response, usage: { input: -1, output: 1 } }),
    async () => ({ text: response, usage: { input, output: 0.1 } }),
  ]) {
    const runtime = createReadingRuntime({ ...options, provide });
    assert.deepEqual(await runtime.dispatch(task, readPlan), { status: "failed" });
    assert.deepEqual(runtime.usage, { calls: 1, tokens: input + 40 });
    assert.equal(runtime.trace[0].accounting, "reserved");
    assert.doesNotMatch(JSON.stringify(runtime.trace), /private/);
  }
});

test("stops further calls when an adapter exceeds either bound", async () => {
  for (const reply of [
    { text: response, usage: { input: input + 1, output: 1 } },
    { text: "", usage: { input: input + 1, output: 0 } },
    { text: response, usage: { input: 0, output: 41 } },
    { text: response, usage: { input, output: 41 } },
    response.padEnd(41),
  ]) {
    const runtime = createReadingRuntime({ ...options, provide: async () => reply });
    assert.equal((await runtime.dispatch(task, readPlan)).status, "failed");
    assert.equal((await runtime.dispatch(task, readPlan)).status, "budget");
    assert.deepEqual(runtime.usage, { calls: 1, tokens: input + 40 });
    const [failed, blocked] = runtime.trace;
    assert.equal(failed.accounting, "reserved");
    assert.equal(blocked.accounting, "none");
    assert.deepEqual(
      failed.overrun,
      typeof reply === "string" ? { input, output: 41 } : reply.usage,
    );
  }
});

const cacheOptions = () => ({
  project: "private project",
  permissions: "private owner",
  schema: "v1",
  store: new Map<string, string>(),
});

test("uses reported usage at the cap and reuses the validated reply without estimating it", async () => {
  const cache = cacheOptions();
  const settings = {
    ...options,
    cache,
    countTokens: (text: string) => text.length + 4,
    maxOutputTokens: response.length,
    provide: async () => ({ text: response, usage: { input, output: response.length } }),
  };
  const runtime = createReadingRuntime(settings);
  assert.deepEqual(await runtime.dispatch(task, readPlan), { status: "ok", value: ["scope"] });
  assert.deepEqual(runtime.usage, { calls: 1, tokens: input + response.length });
  assert.equal(runtime.trace[0].accounting, "reported");
  const cached = createReadingRuntime({ ...settings, maxCalls: 0 });
  assert.deepEqual(await cached.dispatch(task, readPlan), { status: "ok", value: ["scope"] });
  assert.equal(cached.trace[0].status, "cached");
});

test("records a reported overrun before inspecting an unusable reply", async () => {
  const usage = { input, output: 41 };
  const runtime = createReadingRuntime({
    ...options,
    provide: async () => ({ text: "", usage }),
  });
  assert.equal((await runtime.dispatch(task, readPlan)).status, "failed");
  assert.deepEqual(runtime.trace[0].overrun, usage);
  assert.equal((await runtime.dispatch(task, readPlan)).status, "budget");
  assert.deepEqual(runtime.usage, { calls: 1, tokens: input + 40 });
});

test("charges reported input only when the adapter generates no output", async () => {
  const runtime = createReadingRuntime({
    ...options,
    provide: async () => ({ text: "", usage: { input, output: 0 } }),
  });
  assert.equal((await runtime.dispatch(task, readPlan)).status, "failed");
  assert.deepEqual(runtime.usage, { calls: 1, tokens: input });
  assert.equal(runtime.trace[0].accounting, "reported");
});

test("estimates string replies without charging request framing to the output", async () => {
  const runtime = createReadingRuntime({
    ...options,
    maxOutputTokens: response.length,
    countTokens: (text) => text.length + 4,
    countOutputTokens: (text: string) => text.length,
  });
  assert.equal((await runtime.dispatch(task, readPlan)).status, "ok");
  assert.deepEqual(runtime.usage, { calls: 1, tokens: input + 4 + response.length });
  assert.equal(runtime.trace[0].accounting, "estimated");
});

test("caches validated replies only and revalidates each hit without reusing approval", async () => {
  const cache = cacheOptions();
  let calls = 0;
  const runtime = createReadingRuntime({
    ...options,
    cache,
    async provide(value) {
      value.instructions = "Replaced.";
      return ++calls === 1 ? "private reply" : response;
    },
  });
  assert.equal((await runtime.dispatch(task, readPlan)).status, "failed");
  assert.equal(cache.store.size, 0);
  assert.equal((await runtime.dispatch(task, readPlan)).status, "ok");
  const saved = runtime.usage;
  const hit = await runtime.dispatch(task, (raw) => readPlan(raw).length);
  assert.deepEqual(hit, { status: "ok", value: 1 });
  assert.deepEqual(runtime.usage, saved);
  assert.equal(calls, 2);
  assert.deepEqual(
    runtime.trace.map((event) => event.status),
    ["failed", "ok", "cached"],
  );
  assert.doesNotMatch(
    JSON.stringify([runtime.trace, ...cache.store.keys()]),
    /private|scope|Choose/,
  );
  const [key] = cache.store.keys();
  cache.store.set(key, "private invalid reply");
  assert.equal((await runtime.dispatch(task, readPlan)).status, "failed");
  assert.equal(calls, 2);
});

test("isolates projects, permissions, schema, model, instructions and context dependencies", async () => {
  const cache = cacheOptions();
  const base = { ...options, cache };
  const passage = { ...task, context: "# Reviews", references: ["draft"] };
  await createReadingRuntime(base).dispatch(passage, readPlan);
  for (const settings of [
    { ...base, cache: { ...cache, project: "other" } },
    { ...base, cache: { ...cache, permissions: "reader" } },
    { ...base, cache: { ...cache, schema: "v2" } },
    { ...base, models: { ...options.models, plan: "other" } },
  ])
    assert.equal(
      (await createReadingRuntime({ ...settings, maxCalls: 0 }).dispatch(passage, readPlan)).status,
      "budget",
    );
  const runtime = createReadingRuntime({ ...base, maxTokens: 0 });
  for (const change of [
    { instructions: "Review." },
    { context: "# Release" },
    { references: ["approved"] },
  ])
    assert.equal((await runtime.dispatch({ ...passage, ...change }, readPlan)).status, "budget");
  assert.equal((await runtime.dispatch(passage, readPlan)).status, "ok");
  assert.throws(() => createReadingRuntime({ ...base, cache: { ...cache, permissions: " " } }));
});

test("uses a private dependency fingerprint without sending or tracing it", async () => {
  const cache = cacheOptions();
  const runtime = createReadingRuntime({
    ...options,
    cache,
    async provide(payload) {
      assert.deepEqual(payload, task);
      return response;
    },
  });
  for (const dependency of ["scope-a", "scope-a", "scope-b"])
    assert.equal((await runtime.dispatch(task, readPlan, {}, dependency)).status, "ok");
  assert.deepEqual(
    runtime.trace.map((event) => event.accounting),
    ["estimated", "none", "estimated"],
  );
  assert.doesNotMatch(JSON.stringify(runtime.trace), /scope-/);
  assert.equal(cache.store.size, 2);
});
