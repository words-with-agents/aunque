import { posix } from "node:path";
import { checkScripts } from "./scripts.ts";
import { compilePrompts, type AuthoredPrompt } from "./author.ts";
import type { Diagnostic, Entry, Location, Source } from "./catalog.ts";
import {
  compileExceptions,
  compilePrompt,
  type CompiledPrompt,
  type CompileOptions,
  type PromptNode,
} from "./compiler.ts";
import { scopeReader, withCitedPassages, type ScopeCitation } from "./context.ts";
import type { ConflictDiagnostic } from "./conflicts.ts";
import { analyzeSequences } from "./sequence-policy.ts";
import { compileSequences, type SequenceEvent } from "./sequences.ts";
import { inspectInterpretations, type InterpretationOptions } from "./interpretations.ts";
import { compilePassages, type PassageRule } from "./passages.ts";
import { readInstructionTables, type InstructionRow } from "./tables.ts";
import { isPromptFile, projectGuide } from "./markdown.ts";
import { analyzeProgram, type ProgramOptions } from "./policy.ts";
import { logicReport } from "./verification.ts";
import { prepare } from "./report.ts";
import { prerequisite, triagePrerequisites, type PrerequisiteReading } from "./triage.ts";

export type DoctorRule = (entry: Entry, compiled: CompiledPrompt) => readonly number[];

export interface DoctorOptions extends ProgramOptions {
  configure?: (entry: Entry) => CompileOptions;
  rules?: readonly DoctorRule[];
  semantics?: InterpretationOptions;
  lean?: string;
  triage?: boolean;
  context?: boolean;
  project?: boolean;
  inventory?: readonly string[];
  complete?: boolean;
}

const suggestions = new Map([
  ["logic.cycle", "Choose one order for the steps or name the condition for each order."],
  ["logic.conflict", "Specify when each instruction applies or identify the higher authority."],
  ["logic.duplicate", "Keep one copy after checking that both passages have the same audience."],
  ["compiler.review", "Write one action per sentence and state its prerequisite explicitly."],
]);

const prerequisiteHint =
  "List each prerequisite separately. Say whether all must hold or any one will do. Meeting a prerequisite alone does not require the action.";

// Keep node references until projection has mapped both ends back to the input.
function reviewSites({ nodes, relations, scopes }: CompiledPrompt, semantic: boolean) {
  const sites = new Map<Location, { node: PromptNode; prior?: PromptNode; suggestion?: string }>();
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const masked = semantic && new Map(scopes.map((scope) => [scope.id, scope.text]));
  for (const node of nodes) {
    if (node.kind !== "unresolved") continue;
    let suggestion;
    if (masked && node.parent && node.passage && node.reason === "ambiguous") {
      const { offset } = node.passage;
      const text = masked.get(node.parent)!.slice(offset, offset + node.end - node.start);
      if (prerequisite.test(text) && !/\?/.test(text)) suggestion = prerequisiteHint;
    }
    sites.set(node.source, { node, suggestion });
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

type CitedNode = Pick<PromptNode, "start" | "source">;

// Both streams are in source order. Slots can change the width of a line.
function project(prompt: AuthoredPrompt, nodes: CitedNode[]) {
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

type Finding = Diagnostic & {
  rule?: number;
  suggestion?: string;
  first?: Location;
  witness?: ConflictDiagnostic["witness"];
};

function semanticReport(
  passages: PassageRule[],
  rows: InstructionRow[],
  events: SequenceEvent[],
  unmodeled: number,
  options: InterpretationOptions,
  findings: Finding[],
) {
  const { pairs, unbound } = inspectInterpretations(passages, rows, options);
  const { groups, limited, subsumed, unbound: missing } = analyzeSequences(events, options);
  for (const source of limited)
    findings.push({
      code: "semantic.sequenceLimit",
      severity: "warning",
      source,
      message: "Too many conditions or events to check the sequence.",
      suggestion: "Narrow the scope or split independent sequences.",
    });
  for (const { source, related } of [...unbound, ...missing]) {
    findings.push({
      source,
      related,
      severity: "warning",
      code: "semantic.missingBinding",
      message: "The named actor has no confirmed link to the object in the limit.",
      suggestion: "Check the identity before adding a binding for this action and scope.",
    });
  }
  let conflicts = 0,
    conditional = 0;
  for (const [group, { witness, status }] of groups.entries()) {
    if (!witness) continue;
    const { source, first, related, scenario, values } = witness;
    const certain = status === "conflict";
    if (certain) conflicts++;
    else conditional++;
    findings.push({
      source,
      first,
      related,
      witness: { group, scenario, values },
      severity: "warning",
      code: certain ? "semantic.sequenceConflict" : "semantic.conditionalSequence",
      message: certain
        ? "The required actions exceed the limit in every modeled case."
        : "The required actions exceed the limit only under some conditions.",
      suggestion: "Check when each action applies and whether the interval resets.",
    });
  }
  const covered = Map.groupBy(subsumed, (item) => item.source);
  for (const pair of pairs) {
    if (!pair.witness) continue;
    const { source, related } = pair;
    if (pair.kind === "occurrences") {
      if (covered.get(source)?.some((item) => item.related === related)) continue;
      conflicts++;
      findings.push({
        source,
        related,
        severity: "warning",
        code: "semantic.frequencyConflict",
        message: "The required count exceeds the limit in one interval.",
        suggestion: "Reduce the count or specify separate intervals.",
      });
    } else {
      conditional++;
      const advisory = pair.readings.some((r) => r.id === "usual")
        ? "A usual order creates no duty by itself. "
        : "";
      findings.push({
        source,
        related,
        severity: "warning",
        code: "semantic.interpretationSensitive",
        message:
          advisory +
          (pair.kind === "phase"
            ? "Advancing conflicts with the prerequisite only if the order requires moving on before the prerequisite holds."
            : "A repeat conflicts with the limit only if it requires a fresh action in the same interval."),
        suggestion:
          pair.kind === "phase"
            ? "Say whether the order is mandatory and when advancement must wait."
            : "Specify whether the repeat is mandatory, whether it reuses the first result and when the interval resets.",
      });
    }
  }
  return {
    passages: passages.length,
    rows: rows.length,
    pairs: pairs.length,
    conflicts,
    conditional,
    unpaired: unbound.length + missing.length,
    ...(groups.length && { sequences: groups.length }),
    unmodeled,
  };
}

export function doctor(sources: readonly Source[], options: DoctorOptions = {}) {
  const { files, entries, diagnostics, diagnostic, literal, numbers, position } = prepare(sources);
  if (numbers.size !== files.length) throw new TypeError("Supply each file once.");
  const authored = compilePrompts(files);
  const prompts = new Map(authored.prompts.map((p) => [p.id, p]));
  const input = [...entries.filter((e) => !isPromptFile(e.source.path)), ...authored.prompts];
  const reviewed = new Set<string>();
  const triage = options.triage || options.context;
  const mode = options.semantics ?? (triage ? {} : undefined);
  type Position = ReturnType<typeof position>;
  const selected = new Map<
    string,
    {
      kind: PrerequisiteReading["kind"];
      source: Position;
      related?: Position;
      hasReview: boolean;
      context?: { kind: ScopeCitation["kind"]; source: Position; modeled: boolean }[] | null;
    }
  >();
  const findings: Finding[] = [
    ...diagnostics.filter((d) => !d.code.startsWith("prompt.")),
    ...authored.diagnostics,
  ];
  if (options.complete) {
    if (!options.inventory) throw new TypeError("Supply the complete project inventory.");
    findings.push(...checkScripts(files, options.inventory));
  }
  const coverage: CompiledPrompt["coverage"] = {
    directive: 0,
    fact: 0,
    excluded: 0,
    unresolved: 0,
    holes: 0,
  };
  const nodes: PromptNode[] = [];
  const passages: PassageRule[] = [];
  const rows: InstructionRow[] = [];
  const events: SequenceEvent[] = [];
  let unmodeled = 0;
  for (const entry of input) {
    withCitedPassages(entry, () => {
    const config = options.configure ? configure(entry, options.configure) : {};
    if (options.project && entry.kind === "instructions" && projectGuide.test(posix.basename(entry.source.path)))
      config.scope ??= "project:" + posix.dirname(entry.source.path);
    const semantic = mode && compileExceptions(entry, config);
    const compiled = semantic ?? compilePrompt(entry, config);
    const hits = (options.rules ?? []).map((rule) => runRule(rule, entry, compiled));
    const prompt = prompts.get(entry.id);
    const canAnalyze = !!semantic && !compiled.coverage.holes && !entry.branches?.length;
    const sites = reviewSites(compiled, canAnalyze);
    const anchor = !prompt && !literal(entry);
    function locate(items: CitedNode[]) {
      if (prompt) project(prompt, items);
      else if (anchor) for (const item of items) item.source = { ...entry.source };
    }
    const readings = triage && semantic && triagePrerequisites(entry, semantic);
    const context =
      options.context && readings && readings.length && !anchor
        ? scopeReader(entry, compiled)
        : undefined;
    locate(compiled.nodes);
    // Decoded sentences share an expression anchor. Includes have exact source positions.
    function citation(node: PromptNode) {
      return JSON.stringify([position(node.source), anchor ? node.start : undefined]);
    }
    if (readings)
      for (const { index, kind, related } of readings) {
        const node = compiled.nodes[index];
        const key = citation(node);
        if (!selected.has(key))
          selected.set(key, {
            kind,
            source: position(node.source),
            related: related === undefined ? undefined : position(compiled.nodes[related].source),
            hasReview: false,
            ...(options.context && {
              context:
                context?.(node)?.map(({ kind, source, condition }) => ({
                  kind,
                  source: position(source),
                  modeled: kind === "list" || !!condition,
                })) ?? null,
            }),
          });
      }
    if (canAnalyze) {
      for (const { rule, exception } of semantic.exceptions)
        findings.push({
          code: "semantic.exception",
          severity: "warning",
          source: exception.source,
          related: rule.source,
          message: "This exception narrows the preceding instruction without granting permission.",
        });
      const rules = compilePassages(entry, config).filter(
        (rule) => !semantic.uncertain.has(rule.start),
      );
      const table = readInstructionTables(entry, config);
      const sequence = compileSequences(entry, config, semantic.exceptions, semantic.uncertain);
      locate(sequence);
      locate(rules);
      locate(table);
      const byStart = new Map(sequence.map((e) => [e.start, e]));
      for (const event of sequence) events.push(event);
      for (const rule of rules) {
        const event = byStart.get(rule.start);
        // Keep guarded events out of the unconditional checker. Share citations for deduplication.
        if (!event?.conditions.length) passages.push(event ?? rule);
      }
      rows.push(...table);
      if (!compiled.coverage.directive && !rules.length && !table.length && !sequence.length) {
        const first = compiled.nodes.find((node) => node.kind === "unresolved");
        if (first) {
          unmodeled++;
          findings.push({
            source: first.source,
            code: "semantic.unmodeled",
            severity: "warning",
            message: "This entry has unresolved text and no modeled instructions.",
            suggestion: "Review the entry before treating a clean conflict count as evidence.",
          });
        }
      }
    }
    for (const d of compiled.diagnostics) {
      const site = sites.get(d.source);
      const source = site?.node.source ?? entry.source;
      const related = site?.prior?.source;
      if (site?.suggestion) {
        const key = JSON.stringify([source, related, site.suggestion]);
        if (reviewed.has(key)) continue;
        reviewed.add(key);
      }
      if (readings && site && d.code === "compiler.review") {
        const reading = selected.get(citation(site.node));
        if (reading) reading.hasReview = true;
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
    });
  }
  const program = analyzeProgram(nodes, options);
  for (const finding of program.diagnostics) findings.push(finding);
  const semantics = mode && semanticReport(passages, rows, events, unmodeled, mode, findings);
  return {
    ...(semantics && { semantics }),
    ...(triage && { triage: [...selected.values()] }),
    files: files.length,
    entries: input.length,
    fidelity: { pending: coverage.directive },
    logic: logicReport(program, nodes, options.lean),
    coverage,
    diagnostics: findings.map((d) => ({
      ...diagnostic(d),
      rule: d.rule,
      suggestion: d.suggestion ?? suggestions.get(d.code),
    })),
  };
}
