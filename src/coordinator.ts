import { proposeDirective } from "./assist.ts";
import type { Entry } from "./catalog.ts";
import { compilePrompt, type CompileOptions } from "./compiler.ts";
import { readBatch, readingTools, type ClassificationBatch } from "./coordination.ts";
import {
  canFitLabelEvidence,
  canPropose,
  minimumLabelReply,
  readingTask,
  readProposal,
} from "./protocol.ts";
import type { NodeReading } from "./readings.ts";
import { createReadingRuntime, type ReadingRuntimeOptions, type RuntimeTask } from "./runtime.ts";

export interface CoordinationRequest extends ReadingRuntimeOptions {
  consent: true;
  batchSize?: number;
  /** Hold these tokens for proposal and review while classifying. */
  reserveTokens?: number;
}

export type CoordinatedNode = Omit<NodeReading, "status"> & {
  status: NodeReading["status"] | "disputed";
};

type Route = {
  indices: number[];
  reason: "unresolved" | "uncertain" | "dependent" | "independent" | "review";
};

export async function coordinateSkill(
  entry: Entry,
  request: CoordinationRequest,
  options: CompileOptions = {},
) {
  const { consent, batchSize = 4, reserveTokens = 0 } = request;
  if (
    consent !== true ||
    typeof request.provide !== "function" ||
    typeof request.countTokens !== "function"
  )
    throw new TypeError("Authorize a reading with a provider and token counter.");
  if (!Number.isInteger(batchSize) || batchSize < 1 || batchSize > 4)
    throw new RangeError("Classify one to four fragments per batch.");
  if (!Number.isSafeInteger(reserveTokens) || reserveTokens < 0)
    throw new RangeError("Expected a nonnegative token reserve.");

  const runtime = createReadingRuntime(request);
  const snapshot = structuredClone({ entry, options });
  const compiled = compilePrompt(snapshot.entry, snapshot.options);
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
    try {
      node.proposal = await proposeDirective(
        snapshot.entry,
        {
          start: compiled.nodes[id].start,
          text,
          consent,
          async provide() {
            const task = { ...readingTask("propose", text, checks), ...item };
            const validate = (raw: string) => readProposal(raw, text, node.labels);
            const first = await dispatch(task, [id], "independent", validate);
            if (first.status !== "ok" || first.value === null) {
              node.status = first.status === "ok" ? "abstained" : first.status;
              throw new Error();
            }
            const second = await dispatch(
              { ...task, stage: "challenge" },
              [id],
              "review",
              validate,
            );
            if (second.status !== "ok" || first.value !== second.value) {
              node.status = second.status === "ok" ? "disputed" : second.status;
              throw new Error();
            }
            node.status = "failed";
            return first.value;
          },
        },
        snapshot.options,
      );
      node.status = "proposed";
    } catch {
      // Selection and validation can reject locally. Keep only the fixed status.
    }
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
