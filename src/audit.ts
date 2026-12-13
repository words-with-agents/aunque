import { posix } from "node:path";
import { scan } from "./scan.ts";
import type { Source, Diagnostic, Location, Entry } from "./catalog.ts";
import { analyzeClauses } from "./clauses.ts";
import { analyzeConflicts, type ConflictDiagnostic } from "./conflicts.ts";
import { compareRevisions } from "./revision.ts";
import { analyzeSkills } from "./skills.ts";
import { analyzeTurns, reviewQueue, type Turn } from "./turns.ts";

function prompt(file: Source): Entry {
  return {
    text: file.text,
    id: file.path,
    kind: "prompt",
    holes: 0,
    source: { path: file.path, line: 1, column: 1 },
  };
}

type Finding = Diagnostic & Pick<ConflictDiagnostic, "related" | "witness">;

function anonymous(files: readonly Source[]) {
  const numbers = new Map(files.map((file, i) => [file.path, i + 1]));
  const position = ({ path, line, column }: Location) => ({
    file: numbers.get(path)!,
    line,
    column,
  });
  function diagnostic({ code, severity, message, source, related, witness }: Finding) {
    return {
      code,
      severity,
      message,
      source: position(source),
      related: related && position(related),
      witness,
    };
  }
  return { numbers, diagnostic };
}

function counts(keys: string[]) {
  const result: Record<string, number> = {};
  for (const key of keys) result[key] = (result[key] ?? 0) + 1;
  return result;
}

export function audit(
  sources: readonly Source[],
  options: { inventory?: readonly string[]; complete?: boolean } = {},
) {
  const files = sources.map(({ path, text }) => ({
    path: posix.normalize(path.replaceAll("\\", "/")),
    text,
  }));
  const { numbers, diagnostic } = anonymous(files);
  const graph = analyzeSkills(files, options);
  const { entries, diagnostics } = scan(files);
  for (const file of files)
    if (file.path.endsWith(".txt") || !posix.extname(file.path)) entries.push(prompt(file));
  const byFile = files.map((_, i) => ({ file: i + 1, entries: 0, clauses: 0, abstentions: 0 }));
  const review = reviewQueue<{ file: number }>();
  const lineStarts = files.map(({ text }) => [
    0,
    ...Array.from(text.matchAll(/\n/g), ({ index }) => index + 1),
  ]);
  const results = entries.map((entry, i) => {
    const reading = analyzeClauses({ ...entry, id: String(i) });
    const { path, line, column } = entry.source;
    const fileIndex = numbers.get(path)! - 1;
    const row = byFile[fileIndex];
    row.entries++;
    row.clauses += reading.clauses.length;
    row.abstentions += reading.abstentions.length;
    const offset = lineStarts[fileIndex][line - 1] + column - 1;
    if (!files[fileIndex].text.startsWith(entry.text, offset))
      for (const clause of reading.clauses) clause.source = entry.source;
    else if (
      ["", ".txt", ".md"].includes(posix.extname(path)) &&
      (entry.kind === "instructions" || entry.kind === "prompt" || entry.id.endsWith("#body"))
    )
      review.add({ file: row.file }, entry, reading.abstentions);
    return reading;
  });
  const clauses = results.flatMap((r) => r.clauses);
  const abstentions = results.flatMap((r) => r.abstentions);
  const logic = analyzeConflicts(clauses);
  return {
    files: files.length,
    byFile,
    review: review.report(),
    entries: entries.length,
    partial: entries.filter((e) => e.holes).length,
    clauses: clauses.length,
    norms: counts(clauses.map((c) => c.norm)),
    abstentions: counts(abstentions.map((a) => a.reason)),
    references: counts(graph.references.map((r) => r.status)),
    skills: graph.skills.map(({ path, initialBytes, referenceBytes, unmeasured }) => ({
      file: numbers.get(path)!,
      initialBytes,
      referenceBytes,
      unmeasured,
    })),
    diagnostics: [...diagnostics, ...graph.diagnostics, ...logic.diagnostics].map(diagnostic),
  };
}

export class InvalidTurn extends Error {
  line: number;
  constructor(line: number) {
    super("Supply one JSON object with thread, role and text strings per line.");
    this.line = line;
  }
}

export function auditConversation(jsonl: string) {
  const turns: Turn[] = [];
  const lines = jsonl.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  for (const [i, line] of lines.entries()) {
    let turn: Turn;
    try {
      turn = JSON.parse(line);
    } catch {
      throw new InvalidTurn(i + 1);
    }
    if (
      !turn ||
      typeof turn.thread !== "string" ||
      !turn.thread.trim() ||
      typeof turn.role !== "string" ||
      typeof turn.text !== "string"
    )
      throw new InvalidTurn(i + 1);
    turns.push(turn);
  }
  const report = analyzeTurns(turns);
  return { ...report, counts: counts(report.signals.map((s) => s.kind)) };
}

export function auditRevision(
  before: string,
  after: string,
  options: { tokens?: number; facts?: readonly string[] } = {},
) {
  const files = [
    { path: "1", text: before },
    { path: "2", text: after },
  ];
  const { diagnostic } = anonymous(files);
  const review = compareRevisions(prompt(files[0]), prompt(files[1]), options);
  const { score } = review;
  return {
    before: review.before,
    after: review.after,
    score: score && {
      tokens: score.tokens,
      facts: score.facts,
      instructions: score.instructions,
      fidelity: score.fidelity,
      failed: score.failed.length,
      lost: score.lost.length,
      per100: score.per100,
    },
    diagnostics: review.diagnostics.map(diagnostic),
  };
}
