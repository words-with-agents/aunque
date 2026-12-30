import { hash } from "node:crypto";
import type { ScopeCitation } from "./context.ts";
import { compareReadings, type Scenario } from "./agreement.ts";
import { proposeReading, type CompiledSnapshot } from "./assist.ts";
import type { Entry } from "./catalog.ts";
import { prompt } from "./code.ts";
import { compileExceptions, compilePrompt, type CompileOptions } from "./compiler.ts";
import { readBatch, readingTools, type ClassificationBatch } from "./coordination.ts";
import {
  canFitLabelEvidence,
  canPropose,
  minimumLabelReply,
  readingTask,
  readLabels,
  quotedReadings,
  readProposal,
} from "./protocol.ts";
import type { NodeReading } from "./readings.ts";
import {
  authorizedRuntime,
  type ReadingRuntimeOptions,
  type RuntimeTask,
  type Result,
} from "./runtime.ts";
import { verifiedScope, type ScopeReading } from "./scope-reading.ts";
import { hasLiteralSource } from "./source-mapping.ts";
import { selectPrerequisite } from "./triage.ts";

export interface CoordinationRequest extends ReadingRuntimeOptions {
  consent: true;
  batchSize?: number;
  /** Hold these tokens for proposal and review while classifying. */
  reserveTokens?: number;
}

export type CoordinatedNode = Omit<NodeReading, "status"> & {
  status: NodeReading["status"] | "disputed";
  /** Where two disputed readings first differ. */
  scenario?: Scenario;
};

type Route = {
  indices: number[];
  reason: "unresolved" | "uncertain" | "dependent" | "independent" | "review";
};

async function reviewDirective(
  snapshot: CompiledSnapshot,
  node: Omit<CoordinatedNode, "index">,
  start: number,
  text: string,
  ask: (
    stage: "propose" | "challenge",
    validate: (raw: string) => string | null,
  ) => Promise<Result<string | null>>,
  scope?: readonly ScopeCitation[],
) {
  try {
    node.proposal = await proposeReading(
      snapshot,
      {
        start,
        text,
        consent: true,
        async provide() {
          const validate = (raw: string) => readProposal(raw, text, node.labels);
          const first = await ask("propose", validate);
          if (first.status !== "ok" || first.value === null) {
            node.status = first.status === "ok" ? "abstained" : first.status;
            throw new Error();
          }
          const second = await ask("challenge", validate);
          if (second.status !== "ok" || second.value === null) {
            node.status = second.status === "ok" ? "disputed" : second.status;
            throw new Error();
          }
          const [one, two] = [first.value, second.value].map((raw) => quotedReadings(raw, text));
          const differing = one
            .map((reading, i) => two[i] && compareReadings(reading, two[i]))
            .find((agreement) => !agreement?.equal);
          if (one.length !== two.length || differing) {
            node.status = "disputed";
            if (differing && "scenario" in differing) node.scenario = differing.scenario;
            throw new Error();
          }
          node.status = "failed";
          return first.value;
        },
      },
      scope,
    );
    node.status = "proposed";
  } catch {
    // Selection and validation can reject locally. Keep only the fixed status.
  }
}

export async function coordinateSkill(
  entry: Entry,
  request: CoordinationRequest,
  options: CompileOptions = {},
) {
  const { batchSize = 4, reserveTokens = 0 } = request;
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 4)
    throw new RangeError("Classify one to four fragments per batch.");
  if (!Number.isSafeInteger(reserveTokens) || reserveTokens < 0)
    throw new RangeError("Expected a nonnegative token reserve.");

  const runtime = authorizedRuntime(request);
  const snapshot = structuredClone({ entry, options });
  const compiled = compilePrompt(snapshot.entry, snapshot.options);
  const source = { ...snapshot, nodes: compiled.nodes };
  const tools = readingTools(snapshot.entry, compiled);
  const nodes: CoordinatedNode[] = compiled.nodes.map(({ kind }, index) => ({
    index,
    labels: [],
    status: kind === "excluded" ? "excluded" : kind === "unresolved" ? "budget" : "resolved",
  }));
  const routes: Route[] = [];
  function dispatch<T>(
    task: RuntimeTask,
    indices: number[],
    reason: Route["reason"],
    validate: (raw: string) => T,
  ) {
    routes.push({ indices, reason });
    const reserve =
      task.stage === "classify" || task.stage === "escalate"
        ? { calls: 2, tokens: reserveTokens }
        : task.stage === "propose"
          ? { calls: 1 }
          : undefined;
    return runtime.dispatch(task, validate, reserve, tools.dependency(indices));
  }

  let checks: string[] = [];
  async function propose(item: ClassificationBatch["items"][number]) {
    const { id, text } = item;
    const node = nodes[id];
    node.status = "ineligible";
    if (!item.independent) return;
    const task = { ...readingTask("propose", text, checks), ...item };
    await reviewDirective(source, node, compiled.nodes[id].start, text, (stage, validate) =>
      dispatch({ ...task, stage }, [id], stage === "propose" ? "independent" : "review", validate),
    );
  }

  async function classify(
    batch: ClassificationBatch,
    reason: "unresolved" | "uncertain" | "dependent",
  ) {
    const ids = batch.items.map((i) => i.id);
    const task = reason === "unresolved" ? batch : { ...batch, stage: "escalate" as const };
    const result = await dispatch(task, ids, reason, (raw) => readBatch(raw, batch));
    for (const [i, item] of batch.items.entries()) {
      const node = nodes[item.id];
      if (result.status !== "ok") {
        node.status = result.status;
        continue;
      }
      node.labels = result.value[i];
      node.status = node.labels.includes("uncertain") ? "abstained" : "classified";
      if (canPropose(node.labels)) await propose(item);
    }
  }

  type PlanItem = (typeof tools.plan.items)[number];
  function fitsClassification(items: readonly PlanItem[]) {
    const reply = items.map(({ id, text }) => ({ id, ...minimumLabelReply(text) }));
    return runtime.estimatedOutputFits("classify", JSON.stringify(reply));
  }
  let items = tools.plan.items.filter((item) => {
    const { id, text } = item;
    if (canFitLabelEvidence(text) && (!runtime.canRejectByOutputCount || fitsClassification([item])))
      return true;
    nodes[id].status = "failed";
    return false;
  });
  if (items.length) {
    function planFor(items: PlanItem[]) {
      const ids = items.map(({ id }) => id);
      const allowed = new Set(ids);
      return dispatch({ ...tools.plan, items }, ids, "unresolved", (raw) =>
        tools.readPlan(raw, allowed),
      );
    }
    let plan = await planFor(items);
    if (plan.status === "budget" && !runtime.canRejectByOutputCount) {
      const smaller = items.filter((item) => fitsClassification([item]));
      if (smaller.length && smaller.length < items.length) {
        items = smaller;
        plan = await planFor(items);
      }
    }
    const ids = items.map(({ id }) => id);
    if (plan.status === "failed") for (const id of ids) nodes[id].status = "blocked";
    if (plan.status === "ok") {
      checks = plan.value.checks;
      for (let start = 0; start < ids.length; ) {
        let end = start + 1;
        while (
          end < ids.length &&
          end - start < batchSize &&
          fitsClassification(items.slice(start, end + 1))
        )
          end++;
        const batch = tools.batch(ids.slice(start, end), plan.value);
        start = end;
        await classify(batch, "unresolved");
        for (const { id } of batch.items) {
          const { labels } = nodes[id];
          const reason = labels.includes("uncertain")
            ? "uncertain"
            : labels.includes("dependent")
              ? "dependent"
              : undefined;
          if (!reason) continue;
          await classify(
            tools.batch([id], {
              checks,
              tools: [
                { id, tool: "inspectScope" },
                { id, tool: "findReferences" },
              ],
            }),
            reason,
          );
        }
      }
    }
  }
  const trace = runtime.trace.map((event, i) => ({ ...event, ...routes[i] }));
  return { checks, nodes, trace, usage: runtime.usage };
}

export interface PrerequisiteRequest extends ReadingRuntimeOptions {
  start: number;
  consent: true;
  mode?: "propose" | "classify";
  context?: boolean;
  scopeReading?: ScopeReading;
}

export async function coordinatePrerequisite(
  entry: Entry,
  request: PrerequisiteRequest,
  options: CompileOptions = {},
) {
  const { start, mode = "propose", scopeReading } = request;
  if (mode !== "propose" && mode !== "classify") throw new TypeError("Unknown reading mode.");
  const runtime = authorizedRuntime(request);
  const node: Omit<CoordinatedNode, "index"> = { labels: [], status: "ineligible" };
  const finish = () => ({
    status: node.status,
    proposal: node.proposal,
    ...(node.scenario && { scenario: node.scenario }),
    labels: mode === "classify" ? node.labels : undefined,
    trace: runtime.trace,
    usage: runtime.usage,
  });
  const context = request.context === true;
  if (context && !hasLiteralSource(entry)) return finish();
  const snapshot = structuredClone({ entry, options });
  if (
    scopeReading !== undefined &&
    (!context || !verifiedScope(scopeReading, snapshot.entry, start, snapshot.options))
  )
    return finish();
  const compiled = compileExceptions(snapshot.entry, snapshot.options);
  const selected = selectPrerequisite(
    snapshot.entry,
    compiled,
    start,
    mode,
    context,
    scopeReading,
  );
  if (!selected) return finish();
  const { text, scope } = selected;
  const task = readingTask(mode, text, ["conditions", "ambiguity"]);
  task.instructions +=
    mode === "propose"
      ? prompt` Apply the only if rule to only when as well.`
      : prompt` For only when and only if, distinguish descriptions (fact and condition) from restricted commands (prohibition and condition).`;
  const dependency = request.cache && hash("sha256", JSON.stringify(snapshot));
  if (mode === "classify") {
    const context = scope
      .filter((c) => c.kind !== "list")
      .map((c) => c.text)
      .join("\n");
    if (context) task.context = context;
    if (
      !canFitLabelEvidence(text) ||
      (runtime.canRejectByOutputCount &&
        !runtime.estimatedOutputFits("classify", JSON.stringify(minimumLabelReply(text))))
    )
      return finish();
    const result = await runtime.dispatch(task, (raw) => readLabels(raw, text), {}, dependency);
    if (result.status !== "ok") node.status = result.status;
    else {
      node.labels = result.value;
      node.status = node.labels.includes("uncertain") ? "abstained" : "classified";
    }
  } else {
    node.labels = ["prohibition", "condition"];
    const { nodes } = compilePrompt(snapshot.entry, snapshot.options);
    await reviewDirective(
      { ...snapshot, nodes },
      node,
      start,
      text,
      (stage, validate) =>
        runtime.dispatch(
          { ...task, stage },
          validate,
          { calls: stage === "propose" ? 1 : 0 },
          dependency,
        ),
      scope,
    );
  }
  return finish();
}
