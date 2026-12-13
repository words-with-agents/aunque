import assert from "node:assert/strict";
import { test } from "node:test";
import { encode } from "gpt-tokenizer/encoding/o200k_base";
import { proposePromptMerge } from "../src/index.ts";
import { fixture } from "./fixtures/evaluate.ts";
import { instructions, pairs, responses } from "./fixtures/merge-responses.ts";

async function replay(id: keyof typeof pairs, line: string) {
  const [action, when] = pairs[id];
  const text = `You must not ${action}.\nIf ${when}, you may ${action}.`;
  const options = {
    scope: "review",
    authority: "policy",
    rank: 1,
    exceptions: [{ action, when, authority: "exception", rank: 2 }],
    tokenizer: "gpt-tokenizer@3.4.0/o200k_base",
    countTokens: (s: string) => encode(s).length,
  };
  const sent: string[] = [];
  try {
    return await proposePromptMerge(fixture(text), options, {
      start: 0,
      text,
      consent: true,
      provide: async (selected) => {
        sent.push(selected);
        return line;
      },
    });
  } catch (error) {
    if (!(error instanceof TypeError && error.message === "Invalid merge proposal.")) throw error;
    return null;
  } finally {
    assert.deepEqual(sent, [text]);
  }
}

for (const model of ["gpt-6.3-astra", "gpt-6.2-astra"]) {
  for (const prompt of Object.keys(instructions)) {
    test(`replay ${model} ${prompt} merge responses`, async (t) => {
      const rows = responses.filter(([m, p]) => m === model && p === prompt);
      assert.equal(rows.length, 4);
      assert.deepEqual(
        rows.map(([, , id]) => id),
        Object.keys(pairs),
      );
      const counts = {
        calls: rows.length,
        input: 0,
        output: 0,
        unrecognized: 0,
        changed: 0,
        faithful: 0,
        recommended: 0,
        saved: 0,
      };
      for (const [, , id, input, output, line] of rows) {
        counts.input += input;
        counts.output += output;
        const result = await replay(id, line);
        if (!result) {
          counts.unrecognized++;
          continue;
        }
        if (result.decisions.preserved && result.decisions.noAdditions) counts.faithful++;
        else counts.changed++;
        if (result.recommend) {
          counts.recommended++;
          counts.saved += result.check.saved;
        }
        if (prompt === "free") {
          assert.deepEqual(result.decisions.witnesses, [
            { id: "inside.true", lost: ["clear", "may"], added: ["gap"] },
          ]);
          assert.equal(result.check.density, null);
        }
      }
      t.diagnostic(JSON.stringify(counts));
      const expected = prompt === "constrained" ? rows.length : 0;
      assert.equal(counts.unrecognized, 0);
      assert.equal(counts.faithful, expected);
      assert.equal(counts.recommended, expected);
      assert.equal(counts.saved, expected);
    });
  }
}

test("a stronger obligation has a witness, an unrelated condition has no reading", async () => {
  const [, , id, , , line] = responses.find(([, prompt]) => prompt === "constrained")!;
  const changed = await replay(id, line.replace("may", "must"));
  assert.ok(changed);
  assert.equal(changed.recommend, false);
  assert.deepEqual(changed.decisions.witnesses, [
    { id: "inside.true", lost: ["may"], added: ["must"] },
  ]);
  assert.equal(await replay(id, line.replace(pairs[id][1], "the weather changes")), null);
});
