import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import type { PromptNode } from "../src/compiler.ts";
import { createReadingRuntime } from "../src/runtime.ts";
import { batchReply, batchTask, reviewBatch, sameReading, select } from "../src/review.ts";
import { subscriptionReader } from "../src/subscription.ts";
import { units, type Reader, type Unit } from "./score.ts";

// A model reads a case the way `reviewSources` reads a file: the text is cut into
// sentences, each sentence is a target with its headings and neighbours, and the
// review prompt and schema answer for each target. A node covers its target, so
// the scorer aligns it by span like a parsed node. A sentence holds one reading,
// so a gold rule that is a clause of a longer sentence cannot align.

/** Sentence targets, one per sentence of a line. */
export function segments(text: string) {
  const targets: { line: number; text: string }[] = [];
  for (const [i, row] of text.split("\n").entries())
    for (const match of row.matchAll(/\S.*?(?:[.!?;](?:\*\*)?(?=\s|$)|\s[—–]\s|$)/gu)) {
      const sentence = match[0].trimEnd();
      if (/\p{L}/u.test(sentence)) targets.push({ line: i + 1, text: sentence });
    }
  return targets;
}

type Passages = Parameters<typeof batchTask>[1];
type Task = ReturnType<typeof batchTask>;
type Answer = ReturnType<typeof batchReply>[number];

/** Send one task to a model. Resolve to the raw reply, or undefined when the call failed. */
export type Ask = (task: Task) => Promise<string | undefined>;

export interface Recording {
  /** The unit id: a case, or a group of cases read as one file. */
  id: string;
  cases: string[];
  reader: string;
  model: string;
  /** Detects a recording made for other text. */
  hash: string;
  targets: number;
  /** Raw replies per batch of targets. null: the call failed. */
  batches: { propose: string | null; challenge?: string | null }[];
}

const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const batches = (text: string) => Math.ceil(segments(text).length / reviewBatch);

/** Model calls needed to record these units. */
export function callsNeeded(list: readonly Unit[], rounds: 1 | 2) {
  return list.reduce((sum, u) => sum + rounds * batches(u.text), 0);
}

/** Read one unit with the model and keep the raw replies. A failed call ends the unit. */
export async function recordUnit(
  unit: Unit,
  ask: Ask,
  who: { reader: string; model: string },
  rounds: 1 | 2,
): Promise<Recording> {
  const sites = select({
    path: unit.id + ".md",
    text: unit.text,
    selections: segments(unit.text),
  });
  const recording: Recording = {
    id: unit.id,
    cases: unit.cases,
    ...who,
    hash: hash(unit.text),
    targets: sites.length,
    batches: [],
  };
  let failed = false;
  for (let offset = 0; offset < sites.length; offset += reviewBatch) {
    if (failed) {
      recording.batches.push({ propose: null, ...(rounds === 2 && { challenge: null }) });
      continue;
    }
    const passages: Passages = sites
      .slice(offset, offset + reviewBatch)
      .map(({ target, context }, id) => ({ id, target, context }));
    const propose = (await ask(batchTask("propose", passages))) ?? null;
    const challenge =
      rounds === 2 && propose !== null
        ? ((await ask(batchTask("challenge", passages))) ?? null)
        : null;
    failed = propose === null || (rounds === 2 && challenge === null);
    recording.batches.push({ propose, ...(rounds === 2 && { challenge }) });
  }
  return recording;
}

export function writeRecording(file: string, recording?: Recording) {
  if (recording) appendFileSync(file, JSON.stringify(recording) + "\n");
  else writeFileSync(file, "");
}

export function readRecordings(file: string) {
  const recordings = new Map<string, Recording>();
  for (const [n, line] of readFileSync(file, "utf8").split("\n").entries()) {
    if (!line.trim()) continue;
    let recording: Recording;
    try {
      recording = JSON.parse(line);
    } catch {
      throw new SyntaxError(`${file}:${n + 1} is not valid JSON.`);
    }
    if (recordings.has(recording.id))
      throw new TypeError(`${file}: ${recording.id} is recorded twice.`);
    recordings.set(recording.id, recording);
  }
  return recordings;
}

export function agree(first: Answer, second: Answer, target: string): Answer | undefined {
  return first.directive === second.directive && sameReading(first.reading, second.reading, target)
    ? first
    : undefined;
}

/** Read every target of a unit from its recorded replies, or undefined when a reply fails. */
function answers(recording: Recording, sites: ReturnType<typeof select>, agreed: boolean) {
  const count = sites.length;
  if (recording.batches.length !== Math.ceil(count / reviewBatch)) return;
  const out: (Answer | undefined)[] = [];
  try {
    for (const [i, batch] of recording.batches.entries()) {
      const size = Math.min(reviewBatch, count - i * reviewBatch);
      if (batch.propose === null) return;
      const first = batchReply(batch.propose, size);
      if (!agreed) {
        out.push(...first);
        continue;
      }
      if (batch.challenge === undefined) throw new RangeError(`${recording.id} has one reading.`);
      if (batch.challenge === null) return;
      const second = batchReply(batch.challenge, size);
      out.push(...first.map((a, j) => agree(a, second[j], sites[i * reviewBatch + j].target)));
    }
  } catch (error) {
    if (error instanceof RangeError) throw error;
    return;
  }
  return out;
}

/**
 * Score recorded readings with the scorer's `read` signature. A unit whose reading failed,
 * or came back invalid, abstains on every target. Disagreeing readings abstain on that target.
 */
export function modelReader(
  recordings: ReadonlyMap<string, Recording>,
  mode: "single" | "agreed" = "single",
): Reader {
  return ({ id, text, source }) => {
    const recording = recordings.get(id);
    if (!recording) throw new RangeError(`No recorded reading for ${id}.`);
    const sites = select({ path: source.path, text, selections: segments(text) });
    if (recording.hash !== hash(text) || recording.targets !== sites.length)
      throw new RangeError(`The recording of ${id} reads other text. Record it again.`);
    const rows = text.split("\n");
    const lineStart = rows.map((_, i) => rows.slice(0, i).reduce((n, r) => n + r.length + 1, 0));
    const read = answers(recording, sites, mode === "agreed");
    const nodes: PromptNode[] = [];
    for (const [i, { source: where, target }] of sites.entries()) {
      const start = lineStart[where.line - 1] + where.column - 1;
      const origin = {
        id: "model:" + i,
        entryId: where.path,
        scope: "file:" + where.path,
        source: where,
        rank: 0,
        branches: [],
        start,
        end: start + target.length,
        endColumn: where.column + target.length,
      };
      if (!read) nodes.push({ ...origin, kind: "unresolved", reason: "unsupported" });
      else if (!read[i]) nodes.push({ ...origin, kind: "unresolved", reason: "ambiguous" });
      else if (read[i].directive)
        nodes.push(
          read[i].reading
            ? { ...read[i].reading, ...origin, kind: "directive" }
            : { ...origin, kind: "unresolved", reason: "ambiguous" },
        );
    }
    return { nodes };
  };
}

/** Ask a local subscription reader. It never uses an API key. */
export function subscriptionAsk(reader: "claude" | "codex", maxCalls: number) {
  const options = subscriptionReader(reader, maxCalls);
  const runtime = createReadingRuntime(options);
  const ask: Ask = async (task) => {
    const result = await runtime.dispatch(task, (raw) => raw);
    return result.status === "ok" ? result.value : undefined;
  };
  return { ask, model: options.models.propose };
}

export const readerNames = ["claude", "codex"] as const;

export async function recordAll(
  cases: Parameters<typeof units>[0],
  file: string,
  ask: Ask,
  who: { reader: string; model: string },
  rounds: 1 | 2,
) {
  writeRecording(file);
  const recordings = new Map<string, Recording>();
  for (const unit of units(cases)) {
    const recording = await recordUnit(unit, ask, who, rounds);
    writeRecording(file, recording);
    recordings.set(unit.id, recording);
  }
  return recordings;
}
