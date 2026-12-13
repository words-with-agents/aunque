import type { Entry } from "./catalog.ts";
import { compilePrompt, type CompiledPrompt, type CompileOptions } from "./compiler.ts";
import type { DoctorRule } from "./doctor.ts";
import { analyzeProgram } from "./policy.ts";
import { score } from "./score.ts";

const ways = [
  "essence",
  "accident",
  "potency",
  "act",
  "habit",
  "law",
  "prudentialException",
] as const;
type Way = (typeof ways)[number];

export interface PromptReading {
  node: number;
  way: Way;
  evidence?: readonly string[];
  authority?: string;
  scope?: string;
  law?: number;
  case?: string;
  reason?: string;
  approved?: boolean;
}

// These are a reader's annotations. They never alter the authority or force of a rule.
export function reviewWays(compiled: CompiledPrompt, readings: readonly PromptReading[]) {
  const counts = Object.fromEntries(ways.map((way) => [way, 0])) as Record<Way, number>;
  const findings: { node: number; code: string }[] = [];
  const seen = new Set<string>();
  const laws = new Set<number>();
  for (const { node, way, scope, authority } of readings) {
    const key = node + ":" + way;
    if (
      !Number.isSafeInteger(node) ||
      !compiled.nodes[node] ||
      !ways.includes(way) ||
      seen.has(key)
    )
      throw new TypeError("Use a known reading once per node.");
    seen.add(key);
    counts[way]++;
    if (way === "law" && scope?.trim() && authority?.trim()) laws.add(node);
  }
  for (const { node, way, evidence, law, reason, case: situation, approved } of readings) {
    const sources = new Set(evidence?.map((item) => item.trim()).filter(Boolean));
    if (
      (way === "act" && !sources.size) ||
      (way === "habit" && sources.size < 2) ||
      (way === "law" && !laws.has(node)) ||
      (way === "prudentialException" &&
        (law === undefined ||
          !laws.has(law) ||
          law === node ||
          !reason?.trim() ||
          !situation?.trim() ||
          approved !== true))
    )
      findings.push({ node, code: "ways." + way });
  }
  return { counts, findings };
}

export function qualityRule(
  annotate: (entry: Entry, compiled: CompiledPrompt) => readonly PromptReading[],
  record: (report: ReturnType<typeof reviewWays>) => void,
): DoctorRule {
  return (entry, compiled) => {
    const result = reviewWays(compiled, annotate(entry, compiled));
    const indices = result.findings.map((item) => item.node);
    record(result);
    return indices;
  };
}

export interface EditOptions extends CompileOptions {
  countTokens: (text: string) => number;
  readings?: readonly PromptReading[];
}

function measure(entry: Entry, options: EditOptions, readings?: readonly PromptReading[]) {
  const compiled = compilePrompt(entry, options);
  const { nodes, coverage } = compiled;
  const tokens = options.countTokens(entry.text);
  if (!Number.isSafeInteger(tokens) || tokens < 0 || (tokens === 0 && entry.text))
    throw new RangeError("Count tokens with the target model's tokenizer.");
  const totals = { tokens, facts: coverage.fact, instructions: coverage.directive };
  if (
    !nodes.length ||
    coverage.holes ||
    coverage.excluded ||
    coverage.unresolved ||
    (readings && reviewWays(compiled, readings).findings.length) ||
    analyzeProgram(nodes).diagnostics.length
  )
    return { totals };
  const unique = new Set<string>();
  const units = nodes.map((node, i) => {
    const raw = entry.text.slice(node.start, node.end);
    const gap = entry.text.slice(nodes[i - 1]?.end ?? 0, node.start);
    const listIndent = /(?:^|\n)([ \t]*)(?:[-+*•]|\d+[.)])[ \t]+[^\n]*$/.exec(gap)?.[1];
    const meaning =
      node.kind === "directive"
        ? [node.norm, node.action, node.conditions, node.temporal, node.frequency]
        : raw;
    unique.add(JSON.stringify([node.kind, meaning]));
    return {
      kind: node.kind === "directive" ? ("instruction" as const) : ("fact" as const),
      key: JSON.stringify([gap.trim(), listIndent, node.kind, meaning]),
    };
  });
  return unique.size === units.length ? { totals, units } : { totals };
}

/** Compare one replacement in the same source, scope, rank and code branch. */
export function checkPromptEdit(entry: Entry, replacement: string, options: EditOptions) {
  const left = measure(entry, options, options.readings);
  const right = measure({ ...entry, text: replacement }, options);
  const before = left.totals,
    after = right.totals;
  const a = left.units,
    b = right.units;
  if (!a || !b) return { before, after, score: null, recommend: false };
  // Every slot counts, including added or missing instructions. Moving a step changes its slot.
  const tests = Array.from({ length: Math.max(a.length, b.length) }, (_, i) => ({
    id: String(i),
    expected: a[i] ? [a[i].key] : [],
    observed: b[i] ? [b[i].key] : [],
  }));
  const units = a.map(({ kind, key }, i) => ({ id: String(i), kind, kept: key === b[i]?.key }));
  const result = score(after.tokens, units, tests);
  return {
    before,
    after,
    score: result,
    recommend: result.per100 !== null && after.tokens < before.tokens,
  };
}

export function suggestShorterPrompt(entry: Entry, options: EditOptions) {
  const text = entry.text.replace(
    /^([ \t]*(?:(?:[-+*•]|\d+[.)])[ \t]+)?)(?:please|por favor),?[ \t]+(\p{L})/gimu,
    (_, prefix, letter) => prefix + letter.toUpperCase(),
  );
  if (text === entry.text) return null;
  const check = checkPromptEdit(entry, text, options);
  return check.recommend ? { text, check } : null;
}
