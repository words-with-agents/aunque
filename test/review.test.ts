import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { reviewSources, subscriptionReader } from "../src/index.ts";

const sources = [
  { path: "secret/AGENTS.md", text: "Publish the draft." },
  { path: "secret/CLAUDE.md", text: "Never publish the draft." },
];
const rules = ["must", "mustNot"].map((norm, id) => ({
  id,
  directive: true,
  reading: { norm, action: "publish the draft", conditions: [] },
}));
const options = {
  ...subscriptionReader("claude", 2),
  countOutputTokens: (s: string) => s.length,
  consent: true as const,
  provide: async () => JSON.stringify(rules),
};

test("only agreed readings in a shared scope can produce a cross-file proof", async () => {
  const separate = await reviewSources(sources, options);
  assert.equal(separate.hypothetical.pairs, 0);
  const report = await reviewSources(sources, {
    ...options,
    project: true,
    lean: process.env.LEAN,
  });
  assert.equal(report.hypothetical.crossFilePairs, 1);
  assert.equal(report.hypothetical.conflicts, 1);
  assert.equal(report.hypothetical.lean, process.env.LEAN ? "verified" : "notRun");
  assert.deepEqual(report.hypothetical.diagnostics[0].source, { file: 1, line: 1, column: 1 });
  assert.deepEqual(
    report.results.map((r) => [r.status, r.local]),
    [
      ["agreed", "agreed"],
      ["agreed", "agreed"],
    ],
  );
  assert.doesNotMatch(JSON.stringify(report), /secret|draft/);
});

test("ignores comment lines in fenced code when collecting headings", async () => {
  const text = "# Deploy\n```bash\n# if authenticated\nvercel whoami\n```\n## Output\nShow the URL.";
  const seen: unknown[] = [];
  await reviewSources([{ path: "a.md", text, selections: [{ line: 7 }] }], {
    ...options,
    provide: async ({ passages }) => {
      seen.push(passages[0].context.headings);
      return JSON.stringify([{ id: 0, directive: false, reading: null }]);
    },
  });
  assert.deepEqual(seen, [["# Deploy", "## Output"], ["# Deploy", "## Output"]]);
});

test("a second reading sees the same source context without the first proposal", async () => {
  const text = "# Scope\r\n## If linked\r\nUse `git`. Publish the draft.\r\nDone.";
  const calls: string[] = [];
  const report = await reviewSources(
    [{ path: "private.txt", text, selections: [{ line: 3, text: "Publish the draft." }] }],
    {
      ...options,
      showReadings: true,
      provide: async ({ stage, passages }) => {
        calls.push(stage);
        assert.deepEqual(passages, [
          {
            id: 0,
            target: "Publish the draft.",
            context: {
              headings: ["# Scope", "## If linked"],
              before: ["# Scope", "## If linked"],
              original: "Use `git`. Publish the draft.",
              after: "Done.",
            },
          },
        ]);
        return JSON.stringify([stage === "propose" ? rules[0] : { ...rules[1], id: 0 }]);
      },
    },
  );
  assert.deepEqual(calls, ["propose", "challenge"]);
  assert.equal(report.results[0].column, 12);
  assert.equal(report.results[0].status, "disputed");
  assert.equal(report.results[0].first?.reading?.norm, "must");
  assert.equal(report.hypothetical.groups, 0);
});

test("classification is independent of abstention and malformed responses fail closed", async () => {
  const answer = rules.map(({ id }) => ({ id, directive: id === 0, reading: null }));
  const report = await reviewSources(sources, {
    ...options,
    provide: async () => JSON.stringify(answer),
  });
  assert.deepEqual(
    report.results.map((x) => x.status),
    ["abstained", "information"],
  );
  assert.equal(report.hypothetical.groups, 0);
  for (const raw of [
    JSON.stringify([...rules].reverse()),
    JSON.stringify([rules[0], rules[0]]),
    JSON.stringify(rules).replace('"id":0', '"id":0,"id":0'),
    JSON.stringify(rules).replace('"must"', '"maybe"'),
    JSON.stringify(rules).replace('"directive":true', '"directive":false'),
    "private reply",
  ]) {
    const failed = await reviewSources(sources, { ...options, provide: async () => raw });
    assert.equal(failed.results[0].status, "failed");
    assert.equal(failed.usage.calls, 1);
    assert.equal(failed.hypothetical.groups, 0);
    assert.doesNotMatch(JSON.stringify(failed), /private reply|draft/);
  }
});

test("validate all selections, consent and the call budget before disclosure", async () => {
  let calls = 0;
  const opt = {
    ...options,
    provide: async () => {
      calls++;
      return "[]";
    },
  };
  await assert.rejects(reviewSources(sources, { ...opt, consent: false }), TypeError);
  await assert.rejects(
    reviewSources(
      [...sources, { ...sources[0], path: "third.md", selections: [{ line: 2 }] }],
      opt,
    ),
    RangeError,
  );
  await assert.rejects(reviewSources([sources[0], sources[0]], opt), TypeError);
  const report = await reviewSources([{ path: "a.txt", text: "Read.\n".repeat(13) }], {
    ...opt,
    maxCalls: 1,
  });
  assert.equal(report.results[0].status, "budget");
  assert.equal(report.remaining, 1);
  assert.equal(calls, 0);
});

for (const reader of ["claude", "codex"])
  test(reader + " uses the local subscription and refuses API logins", () => {
    const dir = mkdtempSync(join(tmpdir(), "review-test-"));
    try {
      const mock = `#!/usr/bin/env node
const args=process.argv.slice(2);
const claude=process.argv[1].endsWith("claude");
const api=process.env.MOCK_API==="1";
if(process.env.ANTHROPIC_API_KEY||process.env.OPENAI_API_KEY||args.join(" ").includes("private line"))process.exit(1);
if(args.includes("status")){
  if(claude) console.log(JSON.stringify({loggedIn:true,authMethod:api?"api_key":"claude.ai",apiProvider:"firstParty"}));
  else console.error(api?"Logged in using an API key":"Logged in using ChatGPT");
  process.exit(0);
}
if(api)throw Error("unexpected model request");
if(!require("node:fs").readFileSync(0,"utf8").includes("private line"))process.exit(1);
const result='[{"id":0,"directive":false,"reading":null}]';
if(claude){
 if(process.env.CLAUDE_CODE_MAX_OUTPUT_TOKENS!=="16384"||!args.includes("--safe-mode")||!args.includes("claude-haiku-5-5")||args[args.indexOf("--tools")+1]!=="")process.exit(1);
 console.log(JSON.stringify({is_error:false,result,modelUsage:{"claude-haiku-5-5":{inputTokens:5,cacheReadInputTokens:2,cacheCreationInputTokens:1,outputTokens:2}}}));
}else{
 if(!args.includes("gpt-6-luna")||!args.includes("--ephemeral")||!args.includes("read-only")||!args.includes("shell_tool"))process.exit(1);
 console.log(JSON.stringify({type:"item.completed",item:{type:"agent_message",text:result}}));
 console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:8,output_tokens:2}}));
}`;
      writeFileSync(join(dir, reader), mock, { mode: 0o700 });
      function run(api: boolean, consent: boolean) {
        const result = spawnSync(
          process.execPath,
          ["src/cli.ts", "review", "--reader", reader, ...(consent ? ["--consent"] : []), "-"],
          {
            input: "private line",
            encoding: "utf8",
            env: {
              ...process.env,
              PATH: dir + ":" + process.env.PATH,
              MOCK_API: api ? "1" : "0",
              ANTHROPIC_API_KEY: "fake",
              OPENAI_API_KEY: "fake",
            },
          },
        );
        assert.doesNotMatch(result.stdout + result.stderr, /fake|private line/);
        return { code: result.status, data: JSON.parse(result.stdout) };
      }
      const success = run(false, true);
      assert.equal(success.code, 0);
      assert.equal(success.data.usage.tokens, 20);
      assert.equal(success.data.results[0].status, "information");
      const denied = run(true, true);
      assert.equal(denied.code, 2);
      assert.equal(denied.data.results[0].status, "failed");
      assert.equal(run(false, false).data.error.code, "input.invalid");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

test("two readings that differ only in wording agree, and a reversed condition disputes", async () => {
  const text = "Do not publish the draft unless approved.";
  const reading = (positive: boolean, exception: boolean) => ({
    id: 0,
    directive: true,
    reading: {
      norm: "mustNot",
      action: "publish the draft",
      conditions: [{ atom: "approved", positive, exception }],
    },
  });
  const status = async (second: ReturnType<typeof reading>) =>
    (
      await reviewSources([{ path: "a.md", text }], {
        ...options,
        provide: async ({ stage }) =>
          JSON.stringify([stage === "propose" ? reading(false, true) : second]),
      })
    ).results[0];
  assert.equal((await status(reading(false, false))).status, "agreed");
  assert.equal((await status(reading(true, false))).status, "disputed");
});

test("approval alone does not satisfy a compound condition", async () => {
  const text = "Publish if signed and approved.";
  const { results } = await reviewSources([{ path: "a.md", text }], {
    ...options,
    provide: async ({ stage }) => {
      const atom = stage === "propose" ? "signed and approved" : "approved";
      const reading = { norm: "must", action: "Publish", conditions: [{ atom, positive: true, exception: false }] };
      return JSON.stringify([{ id: 0, directive: true, reading }]);
    },
  });
  assert.equal(results[0].status, "disputed");
});

const longText = (batches: number) =>
  Array.from({ length: batches * 12 }, (_, i) => `Update item ${i}.`).join("\n");

/** Replies out of order and records how many batches overlap. */
async function longReview(
  batches: number,
  overrides: Partial<Parameters<typeof reviewSources>[1]> = {},
  failAt = Infinity,
) {
  let live = 0;
  let peak = 0;
  const calls: number[] = [];
  const report = await reviewSources([{ path: "a.md", text: longText(batches) }], {
    ...subscriptionReader("claude", batches * 2),
    consent: true,
    provide: async ({ passages, stage }) => {
      const batch = Number(/\d+/.exec(passages[0].target)) / 12;
      calls.push(batch);
      peak = Math.max(peak, ++live);
      for (let i = 0; i < ((batch * 5) % 7) + 20; i++) await new Promise(setImmediate);
      live--;
      if (batch === failAt) throw new Error("lost");
      return {
        text: JSON.stringify(
          passages.map(({ id, target }: { id: number; target: string }) => ({
            id,
            directive: true,
            reading: { norm: "must", action: target.replace(/\.$/, ""), conditions: [] },
          })),
        ),
        usage: { input: batch + 1, output: stage === "propose" ? 1 : 2 },
      };
    },
    ...overrides,
  });
  return { report, peak, calls };
}

test("overlapping batches give the sequential report, one batch first and then up to ten", async () => {
  const sequential = await longReview(40, { sequential: true });
  const parallel = await longReview(40);
  assert.equal(sequential.peak, 1);
  assert.equal(parallel.peak, 10);
  assert.deepEqual(parallel.calls.slice(0, 2), [0, 0]);
  assert.equal(parallel.calls.length, 80);
  assert.deepEqual(parallel.report, sequential.report);
});

test("a tight budget reads the same leading lines when batches overlap", async () => {
  for (const budget of [
    ...[0, 1, 2, 5, 12, 23].map((maxCalls) => ({ maxCalls })),
    ...[1, 30000, 60000, 100000, 300000, 600000].map((maxTokens) => ({ maxTokens })),
  ]) {
    const sequential = await longReview(12, { ...budget, sequential: true });
    const parallel = await longReview(12, budget);
    assert.deepEqual(parallel.report, sequential.report);
    assert.equal(parallel.calls.length, sequential.calls.length);
  }
});

test("a failed batch stops new batches and wastes at most the calls in the window", async () => {
  const first = await longReview(20, {}, 0);
  assert.deepEqual(first.calls, [0]);
  for (const failAt of [1, 9, 19]) {
    const sequential = await longReview(20, { sequential: true }, failAt);
    const parallel = await longReview(20, {}, failAt);
    assert.deepEqual(parallel.report.results, sequential.report.results);
    assert.equal(parallel.report.remaining, sequential.report.remaining);
    assert.deepEqual(parallel.report.hypothetical, sequential.report.hypothetical);
    assert.equal(parallel.report.usage.calls, parallel.calls.length);
    assert.ok(parallel.calls.length <= sequential.calls.length + 18);
  }
});

test("a failure kills the other reader processes and removes their folders", async () => {
  const dir = mkdtempSync(join(tmpdir(), "review-test-"));
  const { PATH, TMPDIR } = process.env;
  try {
    const mock = `#!/usr/bin/env node
const fs=require("node:fs");
const log=(s)=>fs.appendFileSync(${JSON.stringify(join(dir, "log"))},s+"\\n");
if(process.argv.includes("status")){
  log("login");
  const api=fs.existsSync(${JSON.stringify(join(dir, "api"))});
  console.log(JSON.stringify({loggedIn:true,authMethod:api?"api_key":"claude.ai",apiProvider:"firstParty"}));
}else{
  const {passages}=JSON.parse(fs.readFileSync(0,"utf8"));
  const batch=Number(/[0-9]+/.exec(passages[0].target))/12;
  log(batch+" "+process.pid);
  if(batch===2){
    require("node:child_process").spawn(process.execPath,["-e",\`
      const fs=require("node:fs");
      fs.appendFileSync("log", "ready"+String.fromCharCode(10));
      setInterval(()=>fs.appendFileSync("heartbeat", "."),20);
      setTimeout(()=>process.exit(),5000);
    \`],{cwd:${JSON.stringify(dir)}});
  }
  if(batch===1){
    setInterval(()=>{
      if(fs.readFileSync(${JSON.stringify(join(dir, "log"))},"utf8").includes("ready"))process.exit(1);
    },5);
  }else if(batch===2)setInterval(()=>{},1000);
  else console.log(JSON.stringify({is_error:false,result:JSON.stringify(passages.map(({id})=>({id,directive:false,reading:null}))),modelUsage:{"claude-haiku-5-5":{inputTokens:5,cacheReadInputTokens:2,cacheCreationInputTokens:1,outputTokens:2}}}));
}`;
    writeFileSync(join(dir, "claude"), mock, { mode: 0o700 });
    mkdirSync(join(dir, "tmp"));
    process.env.PATH = dir + ":" + PATH;
    process.env.TMPDIR = join(dir, "tmp");
    const reader = subscriptionReader("claude", 6);
    const report = await reviewSources([{ path: "a.md", text: longText(3) }], {
      ...reader,
      consent: true,
    });
    assert.equal(report.results.length, 24);
    assert.equal(report.results[12].status, "failed");
    assert.equal(report.usage.calls, 4);
    assert.deepEqual(readdirSync(join(dir, "tmp")), []);
    const log = readFileSync(join(dir, "log"), "utf8").trim().split("\n");
    assert.equal(log.filter((line) => line === "login").length, 4);
    const pid = Number(log.find((line) => line.startsWith("2 "))!.split(" ")[1]);
    const alive = () => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    // The system needs a moment to collect a killed process.
    for (let i = 0; i < 200 && alive(); i++) await new Promise((done) => setTimeout(done, 10));
    assert.equal(alive(), false);
    const beats = () =>
      readdirSync(dir).includes("heartbeat") ? readFileSync(join(dir, "heartbeat")).length : 0;
    const before = beats();
    await new Promise((done) => setTimeout(done, 150));
    assert.equal(beats(), before);
    writeFileSync(join(dir, "api"), "");
    const next = await reviewSources([{ path: "a.md", text: longText(1) }], {
      ...reader,
      consent: true,
    });
    assert.equal(next.results[0].status, "failed");
  } finally {
    process.env.PATH = PATH;
    if (TMPDIR === undefined) delete process.env.TMPDIR;
    else process.env.TMPDIR = TMPDIR;
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a later overrun blocks an earlier challenge as a provider failure", async () => {
  const later = Promise.withResolvers<void>();
  const { report } = await longReview(3, {
    async provide({ passages }) {
      const batch = Number(/\d+/.exec(passages[0].target)) / 12;
      if (batch === 1) await later.promise;
      if (batch === 2) setImmediate(() => later.resolve());
      return {
        text: JSON.stringify(passages.map(({ id }: { id: number }) => ({
          id, directive: false, reading: null,
        }))),
        usage: { input: 1, output: batch === 2 ? 20000 : 1 },
      };
    },
  });
  assert.equal(report.usage.calls, 4);
  assert.equal(report.results[12].status, "failed");
  assert.equal(report.trace[3].status, "failed");
  assert.equal(report.trace[4].overrun?.output, 20000);
});

test("failed readings stop action suggestions even with spare budget", async () => {
  const { report } = await longReview(2, { suggestActions: true, maxCalls: 6 }, 1);
  assert.equal(report.usage.calls, 3);
  assert.deepEqual(report.suggestedActions, []);
});
