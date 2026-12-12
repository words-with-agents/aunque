import { evaluate, type Policy, type Decision } from "./logic.ts";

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
  const rules = policy.rules.map((r, i) => {
    const norm = ["must", "mustNot", "may", "needNot"].indexOf(r.norm);
    const cases = r.cases.map((id) => scenarios.indexOf(id));
    return "⟨" + [i, r.rank, norm, "[" + cases.join(",") + "]"].join(", ") + "⟩";
  });
  const claims = policy.scenarios.map((s, i) => {
    const answer = answers[i];
    const status = ["clear", "gap", "conflict", "outside", "leak"].indexOf(answer.status);
    const effective = answer.effective.map((id) => ids.indexOf(id));
    if (status < 0 || effective.includes(-1))
      throw new TypeError("Unknown expected status or rule.");
    return `theorem case_${i} : review rules ${i} ${s.inScope} = (${status}, [${effective.join(",")}]) := by decide`;
  });
  return (
    kernel + "\ndef rules : List Rule := [" + rules.join(", ") + "]\n" + claims.join("\n") + "\n"
  );
}
