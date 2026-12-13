import { diffPolicies } from "./score.ts";
import { evaluate, norms, type Policy, type Decision } from "./logic.ts";

// The generated file contains only numeric indexes, flags and a fixed Lean program.
const kernel = `
structure Rule where
  id : Nat
  rank : Nat
  norm : Nat
  cases : List Nat

def clash (a b : Nat) : Bool :=
  [(0,1), (0,3), (1,2)].contains (min a b, max a b)

def review (rules : List Rule) (i : Nat) (scope : Bool) : Nat × List Nat :=
  let active := rules.filter fun r => r.cases.contains i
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
    return "⟨" + [i, r.rank, norm, "[" + cases.join(",") + "]"].join(", ") + "⟩";
  });
  return "[" + rules.join(", ") + "]";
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
    const status = ["clear", "gap", "conflict", "outside", "leak"].indexOf(answer.status);
    const effective = answer.effective.map((id) => ids.indexOf(id));
    if (status < 0 || effective.includes(-1))
      throw new TypeError("Unknown expected status or rule.");
    return `theorem case_${i} : review rules ${i} ${s.inScope} = (${status}, [${effective.join(",")}]) := by decide`;
  });
  const rules = encodeRules(policy, scenarios);
  return `${kernel}\ndef rules : List Rule := ${rules}\n${claims.join("\n")}\n`;
}

/** Recompute both inclusions in Lean, aligning both policies to the reference scenario order. */
export function leanComparison(reference: Policy, candidate: Policy) {
  const { preserved, noAdditions } = diffPolicies(reference, candidate);
  const scenarios = reference.scenarios.map((s) => s.id);
  const domain = reference.scenarios.map((s, i) => `(${i}, ${s.inScope})`);
  return `${kernel}
def domain : List (Nat × Bool) := [${domain.join(", ")}]
def original : List Rule := ${encodeRules(reference, scenarios)}
def revision : List Rule := ${encodeRules(candidate, scenarios)}

def outcomes (rules : List Rule) (i : Nat) (inside : Bool) : Nat × List Nat :=
  let (status, ids) := review rules i inside
  (status, (rules.filter fun r => ids.contains r.id).map (·.norm))

def retains (a b : List Rule) : Bool :=
  domain.all fun (i, inside) =>
    let (s, xs) := outcomes a i inside
    let (t, ys) := outcomes b i inside
    s == t && xs.all fun x => ys.contains x

theorem preserved : retains original revision = ${preserved} := by decide
theorem noAdditions : retains revision original = ${noAdditions} := by decide
`;
}
