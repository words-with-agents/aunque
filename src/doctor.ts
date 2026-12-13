import { compilePrompts, type AuthoredPrompt } from "./author.ts";
import type { Diagnostic, Entry, Location, Source } from "./catalog.ts";
import {
  compilePrompt,
  type CompiledPrompt,
  type CompileOptions,
  type PromptNode,
} from "./compiler.ts";
import { isPromptFile } from "./markdown.ts";
import { analyzeProgram } from "./policy.ts";
import { prepare } from "./report.ts";

export type DoctorRule = (entry: Entry, compiled: CompiledPrompt) => readonly number[];

export interface DoctorOptions {
  configure?: (entry: Entry) => CompileOptions;
  rules?: readonly DoctorRule[];
}

const suggestions = new Map([
  ["logic.cycle", "Choose one order for the steps or name the condition for each order."],
  ["logic.conflict", "Specify when each instruction applies or identify the higher authority."],
  ["logic.duplicate", "Keep one copy after checking that both passages have the same audience."],
  ["compiler.review", "Write one action per sentence and state its prerequisite explicitly."],
]);

// Keep node references until projection has mapped both ends back to the input.
function reviewSites({ nodes, relations }: CompiledPrompt) {
  const sites = new Map<Location, { node: PromptNode; prior?: PromptNode; suggestion?: string }>();
  const byId = new Map(nodes.map((node) => [node.id, node]));
  for (const node of nodes) {
    if (node.kind === "unresolved") sites.set(node.source, { node });
  }
  for (const { kind, from, to } of relations) {
    if (kind !== "refers" && kind !== "candidate" && kind !== "continues") continue;
    const node = byId.get(from)!;
    const prior = byId.get(to)!;
    const suggestion =
      kind !== "continues"
        ? "Name the object the pronoun refers to."
        : "Keep the whole instruction and its restrictions on one line.";
    const site = { node, prior, suggestion };
    sites.set(node.source, site);
    // Either half of a wrapped instruction can trigger the review.
    if (kind === "continues" && !sites.get(prior.source)?.prior) sites.set(prior.source, site);
  }
  return sites;
}

// Both streams are in source order. Slots can change the width of a line.
function project(prompt: AuthoredPrompt, nodes: PromptNode[]) {
  let part = 0,
    cursor = 0,
    line = 0,
    lineStart = 0;
  let partLine = 0;
  for (const node of nodes) {
    while (prompt.origins[part].end <= node.start) part++;
    const { start, source } = prompt.origins[part];
    while (cursor <= node.start) {
      if (cursor === start) partLine = line;
      if (prompt.text[cursor] === "\n") {
        line++;
        lineStart = cursor + 1;
      }
      cursor++;
    }
    node.source = {
      path: source.path,
      line: source.line + line - partLine,
      column: line === partLine ? source.column + node.start - start : 1 + node.start - lineStart,
    };
  }
}

function configure(entry: Entry, hook: NonNullable<DoctorOptions["configure"]>) {
  try {
    return structuredClone(hook(structuredClone(entry)));
  } catch {
    throw new TypeError("Check the Doctor configuration.");
  }
}

function runRule(rule: DoctorRule, entry: Entry, compiled: CompiledPrompt) {
  try {
    const findings = rule(structuredClone(entry), structuredClone(compiled));
    if (!Array.isArray(findings)) throw new TypeError();
    const indices = new Set<number>(findings);
    for (const n of indices)
      if (!Number.isSafeInteger(n) || n < 0 || n >= compiled.nodes.length) throw new RangeError();
    return indices;
  } catch {
    throw new TypeError("Check the Doctor rule.");
  }
}

export function doctor(sources: readonly Source[], options: DoctorOptions = {}) {
  const { files, entries, diagnostics, diagnostic, literal, numbers } = prepare(sources);
  if (numbers.size !== files.length) throw new TypeError("Supply each file once.");
  const authored = compilePrompts(files);
  const prompts = new Map(authored.prompts.map((p) => [p.id, p]));
  const input = [...entries.filter((e) => !isPromptFile(e.source.path)), ...authored.prompts];
  const reviewed = new Set<string>();
  const findings: (Diagnostic & { rule?: number; related?: Location; suggestion?: string })[] = [
    ...diagnostics.filter((d) => !d.code.startsWith("prompt.")),
    ...authored.diagnostics,
  ];
  const coverage: CompiledPrompt["coverage"] = {
    directive: 0,
    fact: 0,
    excluded: 0,
    unresolved: 0,
    holes: 0,
  };
  const nodes: PromptNode[] = [];
  for (const entry of input) {
    const compiled = compilePrompt(entry, options.configure && configure(entry, options.configure));
    const hits = (options.rules ?? []).map((rule) => runRule(rule, entry, compiled));
    const prompt = prompts.get(entry.id);
    const sites = reviewSites(compiled);
    if (prompt) project(prompt, compiled.nodes);
    else if (!literal(entry)) {
      for (const node of compiled.nodes) node.source = entry.source;
    }
    for (const d of compiled.diagnostics) {
      const site = sites.get(d.source);
      const source = site?.node.source ?? entry.source;
      const related = site?.prior?.source;
      if (related) {
        const key = JSON.stringify([source, related, site.suggestion]);
        if (reviewed.has(key)) continue;
        reviewed.add(key);
      }
      findings.push({ ...d, source, related, suggestion: site?.suggestion });
    }
    for (const [i, indices] of hits.entries())
      for (const n of indices)
        findings.push({
          rule: i + 1,
          source: compiled.nodes[n].source,
          code: "doctor.rule",
          severity: "warning",
          message: "Review this passage against the selected rule.",
        });
    coverage.holes += compiled.coverage.holes;
    for (const node of compiled.nodes) {
      coverage[node.kind]++;
      nodes.push(node);
    }
  }
  for (const finding of analyzeProgram(nodes).diagnostics) findings.push(finding);
  return {
    files: files.length,
    entries: input.length,
    coverage,
    diagnostics: findings.map((d) => ({
      ...diagnostic(d),
      rule: d.rule,
      suggestion: d.suggestion ?? suggestions.get(d.code),
    })),
  };
}
