import type { ConflictGroup } from "./conflicts.ts";
import { encodeGuard } from "./lean-guard.ts";
import { diffPolicies } from "./score.ts";
import { evaluate, norms, type Policy, type Decision } from "./logic.ts";

// The generated file contains only numeric indexes, flags and a fixed Lean program.
const kernel = `
structure Rule (α : Type) where
  id : Nat
  rank : Nat
  norm : Nat
  applies : α → Bool

def clash (a b : Nat) : Bool :=
  [(0,1), (0,3), (1,2)].contains (min a b, max a b)

def review {α : Type} (rules : List (Rule α)) (i : α) (scope : Bool) : Nat × List Nat :=
  let active := rules.filter fun r => r.applies i
  let live := active.filter fun r =>
    active.all fun s => s.rank <= r.rank || !(clash s.norm r.norm)
  let conflict := live.any fun r => live.any fun s => clash r.norm s.norm
  let status := if !scope then (if active.isEmpty then 3 else 4)
    else if conflict then 2 else if live.isEmpty then 1 else 0
  (status, live.map (·.id))
`;

function encodeRules(policy: Policy, scenarios: string[]) {
  const rules = policy.rules.map((r, i) => {
    const norm = norms.indexOf(r.norm);
    const cases = r.cases.map((id) => scenarios.indexOf(id));
    return (
      "⟨" + [i, r.rank, norm, "fun i => [" + cases.join(",") + "].contains i"].join(", ") + "⟩"
    );
  });
  return "[" + rules.join(", ") + "]";
}

function outcome(answer: Pick<Decision, "status" | "effective">, ids: string[]) {
  const status = ["clear", "gap", "conflict", "outside", "leak"].indexOf(answer.status);
  const effective = answer.effective.map((id) => ids.indexOf(id));
  if (status < 0 || effective.includes(-1)) throw new TypeError("Unknown expected status or rule.");
  return `(${status}, [${effective.join(",")}])`;
}

/** Omit expected to check TS/Lean agreement. Supply an independent answer key to test a change. */
export function leanCheck(
  policy: Policy,
  expected?: readonly Pick<Decision, "status" | "effective">[],
) {
  const actual = evaluate(policy);
  const answers = expected ?? actual;
  const scenarios = policy.scenarios.map((s) => s.id);
  const ids = policy.rules.map((r) => r.id);
  if (answers.length !== actual.length) throw new RangeError("Expected an answer per scenario.");
  const claims = policy.scenarios.map((s, i) => {
    const answer = answers[i];
    return `theorem case_${i} : review rules ${i} ${s.inScope} = ${outcome(answer, ids)} := by decide`;
  });
  const rules = encodeRules(policy, scenarios);
  return `${kernel}\ndef rules : List (Rule Nat) := ${rules}\n${claims.join("\n")}\n`;
}

/** Recompute both inclusions in Lean, aligning both policies to the reference scenario order. */
export function leanComparison(reference: Policy, candidate: Policy) {
  const { preserved, noAdditions } = diffPolicies(reference, candidate);
  const scenarios = reference.scenarios.map((s) => s.id);
  const domain = reference.scenarios.map((s, i) => `(${i}, ${s.inScope})`);
  return `${kernel}
def domain : List (Nat × Bool) := [${domain.join(", ")}]
def original : List (Rule Nat) := ${encodeRules(reference, scenarios)}
def revision : List (Rule Nat) := ${encodeRules(candidate, scenarios)}

def outcomes (rules : List (Rule Nat)) (i : Nat) (inside : Bool) : Nat × List Nat :=
  let (status, ids) := review rules i inside
  (status, (rules.filter fun r => ids.contains r.id).map (·.norm))

def retains (a b : List (Rule Nat)) : Bool :=
  domain.all fun (i, inside) =>
    let (s, xs) := outcomes a i inside
    let (t, ys) := outcomes b i inside
    s == t && xs.all fun x => ys.contains x

theorem preserved : retains original revision = ${preserved} := by decide
theorem noAdditions : retains revision original = ${noAdditions} := by decide
`;
}

/** Re-evaluate the guards, including constraints on the domain, before resolving priorities. */
export function conflictProof({ atoms, guards, domain, policy, decisions }: ConflictGroup) {
  evaluate(policy);
  const n = atoms.length;
  const { scenarios, rules } = policy;
  if (
    n > 8 ||
    scenarios.length !== 2 ** n ||
    decisions.length !== scenarios.length ||
    guards.length !== rules.length ||
    scenarios.some((s, i) => s.id !== String(i) || decisions[i].scenario !== s.id)
  )
    throw new RangeError("Expected a complete conflict group in scenario order.");
  const ids = rules.map((r) => r.id);
  const predicates = rules.map(
    (r, i) =>
      `⟨${i}, ${r.rank}, ${norms.indexOf(r.norm)}, fun xs => inside xs && holds xs ${encodeGuard(guards[i])}⟩`,
  );
  const rows = scenarios.map((_, i) => "row_" + i);
  const assignments = rows.map(
    (row, i) =>
      `def ${row} : List Bool := [${atoms.map((_, j) => Boolean(i & (1 << j))).join(",")}]`,
  );
  const claims = scenarios.map((s, i) => {
    const active = rules.flatMap((r, j) => (r.cases.includes(s.id) ? [j] : []));
    return `theorem case_${i} : checkRow ${rows[i]} = (${s.inScope}, [${active.join(",")}], ${outcome(decisions[i], ids)}) := by decide`;
  });
  return `${kernel}
def holds (bits : List Bool) (guard : List (List (Nat × Bool))) : Bool :=
  guard.all fun group => group.any fun (i, b) => bits[i]? == some b

def inside (xs : List Bool) := holds xs ${encodeGuard(domain)}
def rules : List (Rule (List Bool)) := [${predicates.join(",\n  ")}]

def checkRow (xs : List Bool) :=
  (inside xs, (rules.filter fun r => r.applies xs).map (·.id), review rules xs (inside xs))

${assignments.join("\n")}
def domain : List (List Bool) := [${rows.join(", ")}]

def extend : List (List Bool) → List (List Bool)
  | [] => []
  | xs :: rest => (false :: xs) :: (true :: xs) :: extend rest

def assignments : Nat → List (List Bool)
  | 0 => [[]]
  | n+1 => extend (assignments n)

theorem extended (b : Bool) {xs : List Bool} {rows : List (List Bool)}
    (h : xs ∈ rows) : b :: xs ∈ extend rows := by
  induction h with
  | head => cases b; exact .head _; exact .tail _ (.head _)
  | tail _ _ ih => exact .tail _ (.tail _ ih)

theorem covers (xs : List Bool) : xs ∈ assignments xs.length := by
  induction xs with
  | nil => exact .head _
  | cons b _ ih => exact extended b ih

set_option maxRecDepth 4096 in
theorem exhaustive (xs : List Bool) (h : xs.length = ${n}) : xs ∈ domain := by
  have eq : assignments ${n} = domain := by decide
  rw [← eq, ← h]
  exact covers xs

${claims.join("\n")}
`;
}
