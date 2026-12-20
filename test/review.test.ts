import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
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
