import { conflictProof, type ConflictGroup } from "./conflicts.ts";
import { cycleProof, type Cycle } from "./policy.ts";

export interface LeanWorker {
  onmessage: ((event: MessageEvent) => void) | null;
  onerror: ((event: ErrorEvent) => void) | null;
  onmessageerror: ((event: MessageEvent) => void) | null;
  postMessage(data: { id: number; source: string }): void;
  terminate(): void;
}

type Verdict = "verified" | "rejected";

function verdict(reply: unknown, claims: string[]): Verdict | undefined {
  if (
    !reply ||
    typeof reply !== "object" ||
    "fatal" in reply ||
    !("id" in reply) ||
    reply.id !== 1 ||
    !("ok" in reply) ||
    !("exitCode" in reply) ||
    !("messages" in reply) ||
    !Array.isArray(reply.messages)
  )
    return;
  const pending = new Set(claims);
  let rejected = false;
  for (const item of reply.messages) {
    if (!item || typeof item.message !== "string") return;
    if (item.severity === "error") {
      if (
        reply.ok === false &&
        reply.exitCode === 1 &&
        Number.isSafeInteger(item.line) &&
        item.line > 0 &&
        /type mismatch|decide.*is false/is.test(item.message)
      )
        rejected = true;
      else return;
      continue;
    }
    if (item.severity !== "information") return;
    const match =
      /^'(?:_private\.\d+\.)?(\w+)' (?:does not depend on any axioms|depends on axioms: \[propext\])$/.exec(
        item.message,
      );
    if (!match || !pending.delete(match[1])) return;
  }
  if (rejected) return "rejected";
  if (reply.ok === true && reply.exitCode === 0 && !pending.size) return "verified";
}

/** Supply a new, trusted browser worker for each proof. No runtime is downloaded here. */
export async function checkLeanWasm(
  witness: Cycle | ConflictGroup,
  createWorker: () => LeanWorker,
  timeoutMs = 60_000,
): Promise<Verdict> {
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 2_147_483_647)
    throw new RangeError("Expected a positive timer interval.");
  const data = structuredClone(witness);
  const proof = "steps" in data ? cycleProof(data) : conflictProof(data);
  const claims =
    "steps" in data ? ["enabled", "impossible"] : data.policy.scenarios.map((_, i) => "case_" + i);
  const source = proof + claims.map((name) => "#print axioms " + name).join("\n") + "\n";
  const unavailable = new Error("Lean verification unavailable.");
  let worker: LeanWorker | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const current = createWorker();
    worker = current;
    return await new Promise<Verdict>((resolve, reject) => {
      const fail = () => reject(unavailable);
      timer = setTimeout(fail, timeoutMs);
      current.onerror = current.onmessageerror = fail;
      current.onmessage = ({ data }) => {
        const result = verdict(data, claims);
        if (result) resolve(result);
        else fail();
      };
      current.postMessage({ id: 1, source });
    });
  } catch {
    throw unavailable;
  } finally {
    clearTimeout(timer);
    worker?.terminate();
  }
}
