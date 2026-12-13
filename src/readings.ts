import { proposeDirective, type DirectiveProposal } from "./assist.ts";
import type { Entry } from "./catalog.ts";
import { proseLines } from "./clauses.ts";
import { compilePrompt, type CompileOptions, type PromptNode } from "./compiler.ts";
import { lines } from "./markdown.ts";
import {
  canPropose,
  readingTask,
  readLabels,
  readPlan,
  readProposal,
  type ReadingTask,
} from "./protocol.ts";

export interface SkillRequest {
  consent: true;
  provide: (task: ReadingTask) => Promise<string>;
  mode?: "unresolved" | "all";
  maxCalls?: number;
}

const counts = {
  excluded: 0,
  resolved: 0,
  classified: 0,
  ineligible: 0,
  proposed: 0,
  abstained: 0,
  failed: 0,
  budget: 0,
  blocked: 0,
};

export interface NodeReading {
  index: number;
  status: keyof typeof counts;
  labels: string[];
  proposal?: DirectiveProposal;
}

function columns(prefix: string) {
  let width = 0;
  for (const char of prefix) width += char === "\t" ? 4 - (width % 4) : 1;
  return width;
}

// Index the compiler's masked prose by paragraph or list item. A subheading
// keeps its ancestors even when the compiler starts a new local section.
function indexContext(entry: Entry) {
  const rows = new Map(
    Array.from(proseLines(entry, { includeIndented: true }), (row) => [
      entry.text.lastIndexOf("\n", row.index - 1) + 1,
      row,
    ]),
  );
  const headings: { depth: number; title: string; guarded: boolean }[] = [];
  interface Block {
    text: string;
    headings: string;
    guarded: boolean;
    listIndent: number;
    lead: string;
    opaqueTail: boolean;
  }
  interface Passage {
    block: Block;
    offset: number;
    row: { index: number; line: string };
    independent: boolean;
  }
  const passages = new Map<number, Passage>();
  let previous: Passage | undefined;
  let next = 0;
  for (const { line, index } of lines({ text: entry.text, path: entry.source.path })) {
    if (!line.trim()) continue;
    const heading = /^ {0,3}(#{1,6})\s+(.+)/.exec(line);
    if (heading) {
      const depth = heading[1].length;
      while (headings.length && headings.at(-1)!.depth >= depth) headings.pop();
      const title = proseLines({ ...entry, text: heading[2] }).next().value?.line ?? "";
      const probe = compilePrompt({ ...entry, text: line + "\n- Publish." }).nodes.at(-1);
      headings.push({
        depth,
        title: heading[1] + " " + title,
        guarded: probe?.kind !== "directive" || !!probe.guardSource,
      });
    }
    const list = /^[ \t]*(?:[-+*•]|\d+[.)])[ \t]+/.exec(line)?.[0];
    const indent = /^[ \t]*/.exec(line)![0];
    const width = columns(indent);
    const adjacent = previous && !entry.text.slice(next, index).trim() ? previous : undefined;
    const listIndent = adjacent?.block.listIndent ?? 0;
    const continuation = adjacent && listIndent > 0 && width >= listIndent ? adjacent : undefined;
    const row = rows.get(index);
    if (continuation) {
      const { block } = continuation;
      block.guarded = true;
      block.opaqueTail ||= !row || width >= listIndent + 4 || /^[ \t]*(?:`{3,}|~{3,})/.test(line);
      next = index + line.length + 1;
      if (!row || block.opaqueTail) continue;
    } else if (!row || /^(?: {4}|\t)/.test(line)) {
      previous = undefined;
      continue;
    }
    const prior: Passage | undefined = continuation ?? (!list && next === index ? previous : undefined);
    const lead =
      list && adjacent
        ? adjacent.block.lead || (/:(?:\*\*)?$/.test(adjacent.row.line) ? adjacent.row.line + "\n" : "")
        : "";
    const block: Block = prior?.block ?? {
      headings: headings
        .map((h) => h.title + "\n")
        .join("")
        .slice(0, 512),
      text: lead,
      guarded: !!lead || headings.some((h) => h.guarded),
      listIndent: list ? columns(list) : 0,
      lead,
      opaqueTail: false,
    };
    const wraps = prior && !/[.!?;](?:\*\*)?$/.test(prior.row.line);
    if (wraps) prior.independent = false;
    block.text += list ?? (continuation ? indent : "");
    previous = { block, row, offset: block.text.length, independent: !wraps };
    passages.set(row.source.line, previous);
    block.text += row.line + "\n";
    next = index + line.length + 1;
  }
  return ({ source, start, end }: PromptNode) => {
    const item = passages.get(source.line);
    if (!item) return { context: "", independent: false };
    const { block, row, offset } = item;
    const a = start - row.index;
    const limit = 2048 - block.headings.length;
    const from = Math.max(
      0,
      Math.min(offset + a - Math.floor(limit / 2), block.text.length - limit),
    );
    return {
      context: (block.headings + block.text.slice(from, from + limit)).trim().toWellFormed(),
      independent:
        item.independent &&
        !block.guarded &&
        (a === 0 || (a === 2 && row.line.startsWith("**"))) &&
        row.line.slice(a, end - row.index) === entry.text.slice(start, end),
    };
  };
}

/** Consent covers the entire selected entry text, including examples in the plan. */
export async function readSkill(
  entry: Entry,
  { consent, provide, mode = "unresolved", maxCalls = 64 }: SkillRequest,
  options: CompileOptions = {},
) {
  if (consent !== true || typeof provide !== "function" || !["unresolved", "all"].includes(mode))
    throw new TypeError("Authorize one skill reading and select a mode.");
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 0)
    throw new RangeError("Expected a nonnegative call budget.");

  const snapshot = structuredClone({ entry, options });
  const input = snapshot.entry;
  const compiled = compilePrompt(input, snapshot.options);
  const report = { calls: 0, planFailed: 0, ...counts };
  const nodes: NodeReading[] = compiled.nodes.map(({ kind }, index) => ({
    index,
    labels: [],
    status:
      kind === "excluded"
        ? "excluded"
        : kind !== "unresolved" && mode === "unresolved"
          ? "resolved"
          : "budget",
  }));

  let checks: string[] = [];
  const contextFor = indexContext(input);
  function ask(stage: ReadingTask["stage"], text: string, context?: string) {
    report.calls++;
    const task = readingTask(stage, text, [...checks]);
    if (context !== undefined) task.context = context;
    return provide(task);
  }
  if (maxCalls && nodes.some((node) => node.status === "budget")) {
    try {
      checks = readPlan(await ask("plan", input.text));
    } catch {
      report.planFailed++;
    }
  }

  // Classify in source order before spending any of the budget on proposals.
  for (const node of nodes) {
    if (node.status !== "budget") continue;
    if (report.planFailed) {
      node.status = "blocked";
      continue;
    }
    if (report.calls >= maxCalls) break;
    const span = compiled.nodes[node.index];
    const { start, end } = span;
    const text = input.text.slice(start, end);
    try {
      node.labels = readLabels(await ask("classify", text, contextFor(span).context), text);
      node.status = node.labels.includes("uncertain") ? "abstained" : "classified";
    } catch {
      node.status = "failed";
    }
  }

  for (const node of nodes) {
    const span = compiled.nodes[node.index];
    const { kind, start, end } = span;
    if (kind !== "unresolved" || !canPropose(node.labels)) continue;
    const { context, independent } = contextFor(span);
    const text = input.text.slice(start, end);
    node.status = "ineligible";
    if (!independent) continue;
    if (report.calls >= maxCalls) {
      node.status = "budget";
      continue;
    }
    try {
      node.proposal = await proposeDirective(
        input,
        {
          start,
          text,
          consent,
          async provide() {
            node.status = "failed";
            const result = readProposal(await ask("propose", text, context), text, node.labels);
            if (result === null) {
              node.status = "abstained";
              throw new Error();
            }
            return result;
          },
        },
        snapshot.options,
      );
      node.status = "proposed";
    } catch {
      // The local selection gate runs before provide. Keep only the stage's fixed status.
    }
  }
  for (const node of nodes) report[node.status]++;
  return { checks, nodes, report };
}
