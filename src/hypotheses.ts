import { prompt } from "./code.ts";
import {
  interpretationStatus,
  type Interpretation,
  type InterpretationAssumptions,
} from "./interpretations.ts";
import { overlap } from "./overlap.ts";
import { fields, invalid, parseReading } from "./reading-json.ts";

type Sequence = Interpretation["readings"][number]["id"];

export interface HypothesisTask {
  kind: "phase" | "frequency";
  instructions: string;
  evidence: [string, string];
  sequences: Sequence[];
}

export interface HypothesisRequest {
  consent: true;
  maxCalls: number;
  provide: (task: HypothesisTask) => Promise<string>;
}

type Result =
  | { state: "settled" | "unmodeled" | "budget" | "abstained" | "failed" | "invalid" }
  | {
      state: "proposed";
      evidence: HypothesisTask["evidence"];
      assumptions: InterpretationAssumptions;
      status: ReturnType<typeof interpretationStatus>;
    };

const instructions = prompt`Find a hypothetical case where two rules clash. Assume the request applies and both rules have equal priority.
Return only strict JSON. Copy both evidence IDs in order into "evidence". Choose "sequence" from sequences.
Binding means the sequence is mandatory. Usual means it is advisory.
Return null if you cannot propose a case. Never infer which assumptions are true.`;
const facts = {
  phase: prompt`The guard forbids advancing without a prerequisite. The sequence advances to the next phase.
Add only "satisfied" (boolean) for whether the prerequisite holds.`,
  frequency: prompt`The guard forbids repeating one action in the same pass for this actor. The sequence uses the actor twice.
The second use might require a fresh action or reuse the first. The pass boundary is unknown.
Add only "load" ("fresh" or "reuse") and "pass" ("same" or "different").`,
};

function proposal(raw: string, task: HypothesisTask): InterpretationAssumptions | null {
  const data = parseReading(raw);
  if (data === null) return null;
  const phase = task.kind === "phase";
  fields(data, ["evidence", "sequence", ...(phase ? ["satisfied"] : ["load", "pass"])]);
  const { evidence, satisfied, load, pass } = data;
  if (
    !Array.isArray(evidence) ||
    evidence.length !== 2 ||
    evidence.some((id, i) => id !== task.evidence[i])
  )
    invalid();
  const sequence = task.sequences.find((id) => id === data.sequence);
  if (!sequence) invalid();
  if (phase) {
    if (typeof satisfied !== "boolean") invalid();
    return { sequence, satisfied };
  }
  if ((load !== "fresh" && load !== "reuse") || (pass !== "same" && pass !== "different"))
    invalid();
  return { sequence, load, pass };
}

/** Explore an assumption on cited, unresolved pairs without changing the source interpretation. */
export async function proposeHypotheses(
  pairs: readonly Interpretation[],
  { consent, maxCalls, provide }: HypothesisRequest,
) {
  if (consent !== true || typeof provide !== "function")
    throw new TypeError("Authorize hypothesis generation.");
  if (!Number.isSafeInteger(maxCalls) || maxCalls < 0)
    throw new RangeError("Expected a nonnegative call budget.");
  const { provide: ask, dispatch, turn, run } = overlap(provide);
  let calls = 0;
  async function explore(pair: Interpretation, index: number): Promise<Result> {
    if (interpretationStatus(pair) !== "undetermined") return { state: "settled" };
    const { kind } = pair;
    const sequences = (["binding", "usual"] as const).filter((id) =>
      pair.readings.some((r) => r.id === id),
    );
    if (
      (kind !== "phase" && kind !== "frequency") ||
      !pair.witness ||
      !sequences.includes("binding")
    )
      return { state: "unmodeled" };
    if (calls >= maxCalls) return { state: "budget" };
    const task: HypothesisTask = {
      kind,
      instructions: instructions + "\n" + facts[kind],
      evidence: [`guard-${index}`, `sequence-${index}`],
      sequences,
    };
    calls++;
    let raw: string;
    try {
      raw = await dispatch(() => ask(structuredClone(task)));
    } catch {
      return { state: "failed" };
    }
    try {
      const assumptions = proposal(raw, task);
      if (!assumptions) return { state: "abstained" };
      return {
        state: "proposed",
        evidence: task.evidence,
        assumptions,
        status: interpretationStatus(pair, assumptions),
      };
    } catch {
      return { state: "invalid" };
    }
  }

  const jobs = [];
  for (const [index, pair] of structuredClone(pairs).entries()) {
    await turn();
    jobs.push(run(async () => ({ index, ...(await explore(pair, index)) })));
  }
  const items = await Promise.all(jobs);
  return { calls, items };
}
