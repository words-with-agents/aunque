import { hash } from "node:crypto";

const stages = ["plan", "classify", "escalate", "propose", "challenge"] as const;
export type ReadingStage = (typeof stages)[number];
export type RuntimeTask = { stage: ReadingStage; instructions: string; [key: string]: unknown };
type Usage = { input: number; output: number };
export interface ReadingRuntimeOptions {
  models: Record<ReadingStage, string>;
  maxCalls: number;
  maxTokens: number;
  maxOutputTokens: number | Record<ReadingStage, number>;
  /** Count the serialized task conservatively, including any provider overhead. */
  countTokens: (text: string, model: string) => number;
  /** Count raw string replies without request framing. Defaults to countTokens. */
  countOutputTokens?: (text: string, model: string) => number;
  /** Declare whether replies use a local counter or provider usage for output accounting. */
  outputAccounting?: "raw" | "reported";
  /** The signal aborts when the reply is no longer needed. */
  provide: (
    task: RuntimeTask,
    limits: { model: string; maxOutputTokens: number; signal?: AbortSignal },
  ) => Promise<string | { text: string; usage: Usage }>;
  /** Declare that `provide` serves one call at a time, so reviews never overlap its calls. */
  sequential?: true;
  /** The caller owns this private store. Values contain raw, validated replies. */
  cache?: { project: string; permissions: string; schema: string; store: Map<string, string> };
}

export interface ReadingTrace extends Usage {
  stage: ReadingStage;
  model: string;
  status: "ok" | "cached" | "failed" | "budget";
  /** Unknown or invalid usage keeps the full reservation on the budget. */
  accounting: "none" | "reserved" | "estimated" | "reported";
  /** Usage outside the reservation stops further calls. The budget remains capped. */
  overrun?: Usage;
}
export type Result<T> = { status: "ok"; value: T } | { status: "budget" | "failed" };

function count(value: number, min = 0) {
  if (!Number.isSafeInteger(value) || value < min) throw new RangeError("Invalid reading budget.");
  return value;
}

function identifier(value: string) {
  if (typeof value !== "string" || !value.trim())
    throw new TypeError("Expected a reading identifier.");
}

export function authorizedRuntime(request: ReadingRuntimeOptions & { consent: true }) {
  if (
    request.consent !== true ||
    typeof request.provide !== "function" ||
    typeof request.countTokens !== "function"
  )
    throw new TypeError("Authorize a reading with a provider and token counter.");
  return createReadingRuntime(request);
}

// Associate provider calls with one runtime without changing the public limits object.
export const readingSessions = new WeakMap<object, object>();

export function createReadingRuntime(options: ReadingRuntimeOptions, provide = options.provide) {
  const { maxCalls, maxTokens, countTokens, outputAccounting } = options;
  const countOutputTokens = options.countOutputTokens ?? countTokens;
  const canRejectByOutputCount =
    outputAccounting === "raw" ||
    (outputAccounting === undefined && options.countOutputTokens !== undefined);
  const { models, maxOutputTokens } = structuredClone({
    models: options.models,
    maxOutputTokens: options.maxOutputTokens,
  });
  const outputLimit = (stage: ReadingStage) =>
    typeof maxOutputTokens === "number" ? maxOutputTokens : maxOutputTokens[stage];
  count(maxCalls);
  count(maxTokens);
  for (const stage of stages) {
    identifier(models[stage]);
    count(outputLimit(stage), 1);
  }
  const cache = options.cache && { ...options.cache };
  if (cache) {
    identifier(cache.project);
    identifier(cache.permissions);
    identifier(cache.schema);
  }
  const session = {};
  let calls = 0;
  let tokens = 0;
  let overrun = false;
  const events: ReadingTrace[] = [];

  async function dispatch<T>(
    task: RuntimeTask,
    validate: (raw: string) => T | Promise<T>,
    reserve: { calls?: number; tokens?: number } = {},
    dependency?: string,
    signal?: AbortSignal,
  ): Promise<Result<T>> {
    const { stage } = task;
    if (!stages.includes(stage)) throw new TypeError("Unknown reading stage.");
    const model = models[stage];
    const limit = outputLimit(stage);
    const heldCalls = count(reserve.calls ?? 0);
    const heldTokens = count(reserve.tokens ?? 0);
    const event: ReadingTrace = {
      stage,
      model,
      input: 0,
      output: 0,
      status: "failed",
      accounting: "none",
    };
    events.push(event);
    try {
      const serialized = JSON.stringify(task);
      const key =
        cache &&
        hash(
          "sha256",
          JSON.stringify([
            cache.project,
            cache.permissions,
            cache.schema,
            model,
            limit,
            serialized,
            dependency,
          ]),
        );
      const hit = key ? cache?.store.get(key) : undefined;
      if (hit !== undefined) {
        const value = await validate(hit);
        event.status = "cached";
        return { status: "ok", value };
      }

      const input = count(countTokens(serialized, model), 1);
      // A concurrent batch exceeded its reservation. Its trace records the overrun.
      // An interrupted review batch failed because of that provider, not a tight budget.
      if (overrun && signal) return { status: "failed" };
      if (
        overrun ||
        maxCalls - calls <= heldCalls ||
        maxTokens - tokens - heldTokens - input < limit
      ) {
        event.status = "budget";
        return { status: "budget" };
      }
      // Reserve before yielding. On transport errors the full request may have been billed.
      calls++;
      tokens += input + limit;
      event.input = input;
      event.output = limit;
      event.accounting = "reserved";
      const limits = {
        model,
        maxOutputTokens: limit,
        ...(signal && { signal }),
      };
      readingSessions.set(limits, session);
      const reply = await provide(JSON.parse(serialized), limits);
      const used =
        typeof reply === "string"
          ? { input, output: count(countOutputTokens(reply, model), 1) }
          : { input: count(reply.usage.input), output: count(reply.usage.output) };
      if (used.input > input || used.output > limit) {
        overrun = true;
        event.overrun = used;
        return { status: "failed" };
      }
      tokens -= input + limit - used.input - used.output;
      event.input = used.input;
      event.output = used.output;
      event.accounting = typeof reply === "string" ? "estimated" : "reported";
      const raw = typeof reply === "string" ? reply : reply.text;
      if (typeof raw !== "string") return { status: "failed" };
      const value = await validate(raw);
      if (cache && key) cache.store.set(key, raw);
      event.status = "ok";
      return { status: "ok", value };
    } catch {
      // Adapter errors and invalid JSON can contain the source or a private reply.
      return { status: "failed" };
    }
  }
  return {
    dispatch,
    canRejectByOutputCount,
    /** The most a call can cost, or Infinity when its input cannot be counted. */
    charge(task: RuntimeTask) {
      const { stage } = task;
      try {
        return count(countTokens(JSON.stringify(task), models[stage]), 1) + outputLimit(stage);
      } catch {
        return Infinity;
      }
    },
    estimatedOutputFits(stage: ReadingStage, raw: string) {
      try {
        return count(countOutputTokens(raw, models[stage]), 1) <= outputLimit(stage);
      } catch {
        return false;
      }
    },
    /** Budget charged, including full reservations when usage cannot be trusted. */
    get usage() {
      return { calls, tokens };
    },
    get trace() {
      return structuredClone(events);
    },
  };
}
