import { isDeepStrictEqual } from "node:util";
import type { Entry } from "../../src/catalog.ts";
import type { CompiledPrompt } from "../../src/compiler.ts";
import type { Reading, Sample } from "./directives.ts";

export function fixture(text: string): Entry {
  return {
    text,
    source: { path: "sample.md", line: 1, column: 1 },
    kind: "prompt",
    holes: 0,
    id: "sample",
  };
}

type Evidence = Pick<CompiledPrompt, "nodes" | "diagnostics">;

export function grade(expected: Reading[], { nodes, diagnostics }: Evidence) {
  const actual = nodes.filter((node) => node.kind === "directive");
  const warned = diagnostics.some((d) => d.code === "compiler.review");
  if (!expected.length) {
    if (actual.length) return "falsePositive";
    return warned ? "falseAlarm" : "clear";
  }
  if (!actual.length) return warned ? "review" : "miss";
  const exact =
    actual.length === expected.length &&
    actual.every((node, i) => {
      const { norm, action, guard, time } = expected[i];
      const when = guard ? [{ atom: guard[0], positive: guard[1], exception: guard[2] }] : [];
      const sequence = time ? { relation: time[0], action: time[1], event: time[2] } : undefined;
      return (
        norm === node.norm &&
        action === node.action &&
        isDeepStrictEqual(node.conditions, when) &&
        isDeepStrictEqual(node.temporal, sequence)
      );
    });
  return exact ? "exact" : "wrong";
}

export function measure(samples: Sample[], read: (entry: Entry) => Evidence) {
  const counts = {
    positive: 0,
    exact: 0,
    wrong: 0,
    review: 0,
    miss: 0,
    negative: 0,
    clear: 0,
    falsePositive: 0,
    falseAlarm: 0,
  };
  for (const [, text, ...expected] of samples) {
    counts[expected.length ? "positive" : "negative"]++;
    counts[grade(expected, read(fixture(text)))]++;
  }
  return counts;
}
