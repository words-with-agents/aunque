import { proposeReading, type DirectiveProposal } from "./assist.ts";
import type { Entry } from "./catalog.ts";
import { compilePrompt, type CompileOptions } from "./compiler.ts";
import { readingContext } from "./context.ts";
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
  const source = { ...snapshot, nodes: compiled.nodes };
  const { read } = readingContext(compiled);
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
      const { context } = read(span);
      node.labels = readLabels(await ask("classify", text, context), text);
      node.status = node.labels.includes("uncertain") ? "abstained" : "classified";
    } catch {
      node.status = "failed";
    }
  }

  for (const node of nodes) {
    const span = compiled.nodes[node.index];
    const { kind, start, end } = span;
    if (kind !== "unresolved" || !canPropose(node.labels)) continue;
    const { context, independent } = read(span);
    const text = input.text.slice(start, end);
    node.status = "ineligible";
    if (!independent) continue;
    if (report.calls >= maxCalls) {
      node.status = "budget";
      continue;
    }
    try {
      node.proposal = await proposeReading(
        source,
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
      );
      node.status = "proposed";
    } catch {
      // The local selection gate runs before provide. Keep only the stage's fixed status.
    }
  }
  for (const node of nodes) report[node.status]++;
  return { checks, nodes, report };
}
