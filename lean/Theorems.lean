-- Theorems about the kernel that src/lean.ts generates. test/theorems.test.ts checks
-- that the definitions below match the generated text byte for byte.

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

section Comparison
variable (domain : List (Nat × Bool))

def outcomes (rules : List (Rule Nat)) (i : Nat) (inside : Bool) : Nat × List Nat :=
  let (status, ids) := review rules i inside
  (status, (rules.filter fun r => ids.contains r.id).map (·.norm))

def retains (a b : List (Rule Nat)) : Bool :=
  domain.all fun (i, inside) =>
    let (s, xs) := outcomes a i inside
    let (t, ys) := outcomes b i inside
    s == t && xs.all fun x => ys.contains x
end Comparison

namespace Kernel

variable {α : Type}

/-- The rules that apply to a scenario. -/
def active (rules : List (Rule α)) (i : α) : List (Rule α) :=
  rules.filter fun r => r.applies i

/-- The applicable rules that no higher-ranked applicable rule overrides. -/
def live (rules : List (Rule α)) (i : α) : List (Rule α) :=
  (active rules i).filter fun r =>
    (active rules i).all fun s => s.rank <= r.rank || !(clash s.norm r.norm)

theorem review_eq (rules : List (Rule α)) (i : α) (scope : Bool) :
    review rules i scope =
      ((if !scope then (if (active rules i).isEmpty then 3 else 4)
        else if (live rules i).any (fun r => (live rules i).any fun s => clash r.norm s.norm) then 2
        else if (live rules i).isEmpty then 1 else 0),
       (live rules i).map (·.id)) := rfl

/-! ## P1: resolution means what the docs say -/

/-- Norms are `must` 0, `mustNot` 1, `may` 2, `needNot` 3, as in `norms` in src/logic.ts. -/
theorem clash_iff (a b : Nat) :
    clash a b = true ↔
      (a = 0 ∧ (b = 1 ∨ b = 3)) ∨ (a = 1 ∧ (b = 0 ∨ b = 2)) ∨ (a = 2 ∧ b = 1) ∨ (a = 3 ∧ b = 0) := by
  simp [clash]
  omega

theorem clash_comm (a b : Nat) : clash a b = clash b a := by
  simp [clash, Nat.min_comm, Nat.max_comm]

theorem clash_self (a : Nat) : clash a a = false := by
  rw [Bool.eq_false_iff]; intro h; rw [clash_iff] at h; omega

theorem live_sub (rules : List (Rule α)) (i : α) {r : Rule α} (h : r ∈ live rules i) :
    r ∈ active rules i := (List.mem_filter.1 h).1

theorem mem_active {rules : List (Rule α)} {i : α} {r : Rule α} :
    r ∈ active rules i ↔ r ∈ rules ∧ r.applies i = true := by
  simp [active]

theorem mem_live {rules : List (Rule α)} {i : α} {r : Rule α} :
    r ∈ live rules i ↔ r ∈ active rules i ∧
      ∀ s ∈ active rules i, s.rank ≤ r.rank ∨ clash s.norm r.norm = false := by
  simp [live, List.all_eq_true]

/-- A higher-ranked rule that clashes overrides a lower one. -/
theorem overridden {rules : List (Rule α)} {i : α} {r s : Rule α}
    (hs : s ∈ active rules i) (rank : r.rank < s.rank) (c : clash s.norm r.norm = true) :
    r ∉ live rules i := by
  intro h
  rcases (mem_live.1 h).2 s hs with h | h
  · omega
  · simp_all

/-- A rule of the highest rank among the applicable ones always takes effect. -/
theorem top_live {rules : List (Rule α)} {i : α} {r : Rule α} (hr : r ∈ active rules i)
    (top : ∀ s ∈ active rules i, s.rank ≤ r.rank) : r ∈ live rules i :=
  mem_live.2 ⟨hr, fun s hs => .inl (top s hs)⟩

theorem exists_top : ∀ l : List (Rule α), l ≠ [] → ∃ r ∈ l, ∀ s ∈ l, s.rank ≤ r.rank
  | [], h => absurd rfl h
  | r :: t, _ => by
    by_cases ht : t = []
    · subst ht; exact ⟨r, by simp, by simp⟩
    · obtain ⟨m, hm, top⟩ := exists_top t ht
      by_cases h : r.rank ≤ m.rank
      · refine ⟨m, by simp [hm], ?_⟩
        intro s hs
        rcases List.mem_cons.1 hs with rfl | hs
        · exact h
        · exact top s hs
      · refine ⟨r, by simp, ?_⟩
        intro s hs
        rcases List.mem_cons.1 hs with rfl | hs
        · exact Nat.le_refl _
        · have := top s hs; omega

/-- Some rule takes effect exactly when some rule applies. -/
theorem live_eq_nil (rules : List (Rule α)) (i : α) :
    live rules i = [] ↔ active rules i = [] := by
  constructor
  · intro h
    cases ha : active rules i with
    | nil => rfl
    | cons r t =>
      obtain ⟨m, hm, top⟩ := exists_top (active rules i) (by simp [ha])
      have := top_live hm top
      simp [h] at this
  · intro h; simp [live, h]

/-- Two rules that both take effect clash only at equal rank. -/
theorem live_clash_rank {rules : List (Rule α)} {i : α} {r s : Rule α}
    (hr : r ∈ live rules i) (hs : s ∈ live rules i) (c : clash r.norm s.norm = true) :
    r.rank = s.rank := by
  have c' : clash s.norm r.norm = true := by rw [clash_comm]; exact c
  have a := (mem_live.1 hr).2 s (live_sub _ _ hs)
  have b := (mem_live.1 hs).2 r (live_sub _ _ hr)
  rw [c'] at a
  rw [c] at b
  simp at a b
  omega

theorem effective (rules : List (Rule α)) (i : α) (scope : Bool) :
    (review rules i scope).2 = (live rules i).map (·.id) := rfl

/-- `gap` (1): in scope and no rule applies. -/
theorem gap_iff (rules : List (Rule α)) (i : α) :
    (review rules i true).1 = 1 ↔ ∀ r ∈ rules, r.applies i = false := by
  have key : (∀ r ∈ rules, r.applies i = false) ↔ live rules i = [] := by
    rw [live_eq_nil]; simp [active, List.filter_eq_nil_iff]
  rw [key, review_eq]
  by_cases hl : live rules i = []
  · simp [hl]
  · have : (live rules i).isEmpty = false := by simpa using hl
    simp only [Bool.not_true, Bool.false_eq_true, ↓reduceIte, this]
    split <;> simp_all

/-- `conflict` (2): in scope and two rules that take effect clash. -/
theorem conflict_iff (rules : List (Rule α)) (i : α) :
    (review rules i true).1 = 2 ↔
      ∃ r ∈ live rules i, ∃ s ∈ live rules i, clash r.norm s.norm = true := by
  rw [review_eq]
  simp only [Bool.not_true, Bool.false_eq_true, ↓reduceIte]
  by_cases h : ∃ r ∈ live rules i, ∃ s ∈ live rules i, clash r.norm s.norm = true
  · have : ((live rules i).any fun r => (live rules i).any fun s => clash r.norm s.norm) = true := by
      simpa [List.any_eq_true] using h
    simp [this, h]
  · have : ((live rules i).any fun r => (live rules i).any fun s => clash r.norm s.norm) = false := by
      simpa [List.any_eq_true] using h
    simp only [this, Bool.false_eq_true, ↓reduceIte, h, iff_false]
    split <;> omega

/-- `clear` (0): in scope, some rule applies, and no two rules that take effect clash. -/
theorem clear_iff (rules : List (Rule α)) (i : α) :
    (review rules i true).1 = 0 ↔
      (∃ r ∈ rules, r.applies i = true) ∧
      ∀ r ∈ live rules i, ∀ s ∈ live rules i, clash r.norm s.norm = false := by
  have some : (∃ r ∈ rules, r.applies i = true) ↔ live rules i ≠ [] := by
    rw [ne_eq, live_eq_nil]; simp [active, List.filter_eq_nil_iff]
  rw [some, review_eq]
  simp only [Bool.not_true, Bool.false_eq_true, ↓reduceIte]
  by_cases h : ∃ r ∈ live rules i, ∃ s ∈ live rules i, clash r.norm s.norm = true
  · have : ((live rules i).any fun r => (live rules i).any fun s => clash r.norm s.norm) = true := by
      simpa [List.any_eq_true] using h
    simp only [this, ↓reduceIte]
    obtain ⟨r, hr, s, hs, c⟩ := h
    constructor
    · intro h; exact absurd h (by decide)
    · rintro ⟨_, all⟩; simp [all r hr s hs] at c
  · have : ((live rules i).any fun r => (live rules i).any fun s => clash r.norm s.norm) = false := by
      simpa [List.any_eq_true] using h
    simp only [this, Bool.false_eq_true, ↓reduceIte]
    have all : ∀ r ∈ live rules i, ∀ s ∈ live rules i, clash r.norm s.norm = false := by
      intro r hr s hs; simpa using fun c => h ⟨r, hr, s, hs, c⟩
    by_cases hl : live rules i = []
    · simp [hl]
    · simp [hl]; exact all

/-- Outside scope, `outside` (3) when no rule applies and `leak` (4) otherwise. -/
theorem outside_iff (rules : List (Rule α)) (i : α) :
    (review rules i false).1 = 3 ↔ ∀ r ∈ rules, r.applies i = false := by
  rw [review_eq]; by_cases h : active rules i = [] <;> simp_all [active, List.filter_eq_nil_iff]

theorem leak_iff (rules : List (Rule α)) (i : α) :
    (review rules i false).1 = 4 ↔ ∃ r ∈ rules, r.applies i = true := by
  rw [review_eq]; by_cases h : active rules i = [] <;> simp_all [active, List.filter_eq_nil_iff]

/-! ## P2: the order of the rules never changes the report -/

theorem active_perm {rules rules' : List (Rule α)} (p : rules.Perm rules') (i : α) :
    (active rules i).Perm (active rules' i) := p.filter _

theorem live_perm {rules rules' : List (Rule α)} (p : rules.Perm rules') (i : α) :
    (live rules i).Perm (live rules' i) := by
  have pa := active_perm p i
  have same : (fun r : Rule α => (active rules i).all fun s => s.rank <= r.rank || !(clash s.norm r.norm)) =
      (fun r => (active rules' i).all fun s => s.rank <= r.rank || !(clash s.norm r.norm)) := by
    funext r
    rw [Bool.eq_iff_iff]
    simp only [List.all_eq_true]
    exact ⟨fun h s hs => h s (pa.mem_iff.2 hs), fun h s hs => h s (pa.mem_iff.1 hs)⟩
  unfold live
  rw [same]
  exact pa.filter _

/-- Reordering the rules keeps the status and the effective rules, up to order. -/
theorem review_perm {rules rules' : List (Rule α)} (p : rules.Perm rules') (i : α) (scope : Bool) :
    (review rules i scope).1 = (review rules' i scope).1 ∧
      (review rules i scope).2.Perm (review rules' i scope).2 := by
  have pa := active_perm p i
  have pl := live_perm p i
  have e1 : (active rules i).isEmpty = (active rules' i).isEmpty := by
    rw [Bool.eq_iff_iff]; simp only [List.isEmpty_iff, ← List.length_eq_zero_iff, pa.length_eq]
  have e2 : (live rules i).isEmpty = (live rules' i).isEmpty := by
    rw [Bool.eq_iff_iff]; simp only [List.isEmpty_iff, ← List.length_eq_zero_iff, pl.length_eq]
  have e3 : ((live rules i).any fun r => (live rules i).any fun s => clash r.norm s.norm) =
      ((live rules' i).any fun r => (live rules' i).any fun s => clash r.norm s.norm) := by
    rw [Bool.eq_iff_iff]; simp only [List.any_eq_true]
    constructor
    · rintro ⟨r, hr, s, hs, c⟩; exact ⟨r, pl.mem_iff.1 hr, s, pl.mem_iff.1 hs, c⟩
    · rintro ⟨r, hr, s, hs, c⟩; exact ⟨r, pl.mem_iff.2 hr, s, pl.mem_iff.2 hs, c⟩
  rw [review_eq, review_eq, e1, e2, e3]
  exact ⟨rfl, pl.map _⟩

/-! ## P3: a rule changes only the scenarios it applies to -/

theorem active_skip {rules₁ rules₂ : List (Rule α)} {r : Rule α} {i : α} (h : r.applies i = false) :
    active (rules₁ ++ r :: rules₂) i = active (rules₁ ++ rules₂) i := by
  simp [active, List.filter_append, h]

/-- Adding a rule anywhere leaves every scenario it does not apply to exactly as it was:
the same status and the same effective rules in the same order. -/
theorem review_skip {rules₁ rules₂ : List (Rule α)} {r : Rule α} {i : α} (scope : Bool)
    (h : r.applies i = false) :
    review (rules₁ ++ r :: rules₂) i scope = review (rules₁ ++ rules₂) i scope := by
  rw [review_eq, review_eq]
  unfold live
  rw [active_skip h]

/-- The same for any number of added rules, none of which apply. -/
theorem review_append_skip {rules extra : List (Rule α)} {i : α} (scope : Bool)
    (h : ∀ r ∈ extra, r.applies i = false) :
    review (rules ++ extra) i scope = review rules i scope := by
  have : active (rules ++ extra) i = active rules i := by
    have none : (extra.filter fun r => r.applies i) = [] :=
      List.filter_eq_nil_iff.2 fun r hr => by simp [h r hr]
    simp [active, List.filter_append, none]
  rw [review_eq, review_eq]
  unfold live
  rw [this]

/-! ## P4: `retains` is a preorder, and mutual retention means equal outcomes -/

theorem retains_iff (domain : List (Nat × Bool)) (a b : List (Rule Nat)) :
    retains domain a b = true ↔ ∀ p ∈ domain,
      (outcomes a p.1 p.2).1 = (outcomes b p.1 p.2).1 ∧
      ∀ x ∈ (outcomes a p.1 p.2).2, x ∈ (outcomes b p.1 p.2).2 := by
  simp [retains, List.all_eq_true]

theorem retains_refl (domain : List (Nat × Bool)) (a : List (Rule Nat)) :
    retains domain a a = true :=
  (retains_iff domain a a).2 fun _ _ => ⟨rfl, fun _ h => h⟩

theorem retains_trans (domain : List (Nat × Bool)) {a b c : List (Rule Nat)}
    (ab : retains domain a b = true) (bc : retains domain b c = true) :
    retains domain a c = true := by
  rw [retains_iff] at *
  intro p hp
  obtain ⟨s1, x1⟩ := ab p hp
  obtain ⟨s2, x2⟩ := bc p hp
  exact ⟨s1.trans s2, fun x h => x2 x (x1 x h)⟩

/-- `preserved` and `noAdditions` together mean the same status and the same set of
effective norms in every scenario of the domain. -/
theorem retains_both (domain : List (Nat × Bool)) {a b : List (Rule Nat)}
    (ab : retains domain a b = true) (ba : retains domain b a = true) :
    ∀ p ∈ domain, (outcomes a p.1 p.2).1 = (outcomes b p.1 p.2).1 ∧
      ∀ x, x ∈ (outcomes a p.1 p.2).2 ↔ x ∈ (outcomes b p.1 p.2).2 := by
  rw [retains_iff] at ab ba
  intro p hp
  exact ⟨(ab p hp).1, fun x => ⟨(ab p hp).2 x, (ba p hp).2 x⟩⟩

/-- The converse: the same status and the same set of effective norms in every scenario
is exactly what `preserved` and `noAdditions` check. -/
theorem retains_of_same (domain : List (Nat × Bool)) {a b : List (Rule Nat)}
    (same : ∀ p ∈ domain, (outcomes a p.1 p.2).1 = (outcomes b p.1 p.2).1 ∧
      ∀ x, x ∈ (outcomes a p.1 p.2).2 ↔ x ∈ (outcomes b p.1 p.2).2) :
    retains domain a b = true ∧ retains domain b a = true := by
  refine ⟨(retains_iff domain a b).2 fun p hp => ?_, (retains_iff domain b a).2 fun p hp => ?_⟩
  · exact ⟨(same p hp).1, fun x => ((same p hp).2 x).1⟩
  · exact ⟨(same p hp).1.symm, fun x => ((same p hp).2 x).2⟩

/-! ## P5: an accepted merge keeps every effective permission

`checkPromptMerge` recommends a merge only when every scenario keeps the same status and the
same set of effective norms, which `retains_of_same` turns into `retains` both ways. Reading
the English stays outside Lean. -/

/-- A norm that takes effect before a retained revision still takes effect after it, so `may`
(2) and `needNot` (3) survive. -/
theorem retains_keeps (domain : List (Nat × Bool)) {a b : List (Rule Nat)}
    (ab : retains domain a b = true) {p : Nat × Bool} (hp : p ∈ domain) {x : Nat}
    (hx : x ∈ (outcomes a p.1 p.2).2) : x ∈ (outcomes b p.1 p.2).2 :=
  ((retains_iff domain a b).1 ab p hp).2 x hx

/-- The four scenarios `checkPromptMerge` builds, in its order: outside.false, outside.true,
inside.false, inside.true. -/
def mergeDomain : List (Nat × Bool) := [(0, false), (1, false), (2, true), (3, true)]

/-- A default ban and a higher-ranked permission when the condition holds, as
`checkPromptMerge` encodes them. test/theorems.test.ts checks the encoding. -/
def banWithException (ban exception : Nat) : List (Rule Nat) :=
  [⟨0, ban, 1, fun i => [2,3].contains i⟩, ⟨1, exception, 2, fun i => [3].contains i⟩]

theorem banWithException_resolves {ban exception : Nat} (h : ban < exception) :
    review (banWithException ban exception) 0 false = (3, []) ∧
    review (banWithException ban exception) 1 false = (3, []) ∧
    review (banWithException ban exception) 2 true = (0, [0]) ∧
    review (banWithException ban exception) 3 true = (0, [1]) := by
  have h1 : ¬ exception ≤ ban := by omega
  simp [review, banWithException, clash, Nat.le_of_lt h, h1]

/-- `Do not X unless Y.` bans only when the condition fails, so it loses the permission. -/
theorem unless_loses_permission (ban exception rank : Nat) (h : ban < exception) :
    retains mergeDomain (banWithException ban exception) [⟨0, rank, 1, fun i => [2].contains i⟩]
      = false := by
  have h1 : ¬ exception ≤ ban := by omega
  simp [retains, outcomes, mergeDomain, review, banWithException, clash, Nat.le_of_lt h, h1]

/-- `Do not X.` alone loses the permission too. -/
theorem plain_ban_loses_permission (ban exception rank : Nat) (h : ban < exception) :
    retains mergeDomain (banWithException ban exception) [⟨0, rank, 1, fun i => [2,3].contains i⟩]
      = false := by
  have h1 : ¬ exception ≤ ban := by omega
  simp [retains, outcomes, mergeDomain, review, banWithException, clash, Nat.le_of_lt h, h1]

/-! ## P6 and P7: a strict order can run exactly when it has no cycle

`analyzeProgram` turns each mandatory `before` or `after` into a step `from → to` between
action numbers, and running every action once means a time for each with
`time from < time to` for every step. -/

/-- A time for each action that every step respects. -/
def Respects (steps : List (Nat × Nat)) (time : Nat → Nat) : Prop :=
  ∀ e ∈ steps, time e.1 < time e.2

/-- `b` follows `a` through one or more steps. -/
inductive Follows (steps : List (Nat × Nat)) : Nat → Nat → Prop
  | step {a b} : (a, b) ∈ steps → Follows steps a b
  | trans {a b c} : Follows steps a b → Follows steps b c → Follows steps a c

theorem Follows.lt {steps : List (Nat × Nat)} {time : Nat → Nat} (h : Respects steps time)
    {a b : Nat} (f : Follows steps a b) : time a < time b := by
  induction f with
  | step m => exact h _ m
  | trans _ _ ih1 ih2 => exact Nat.lt_trans ih1 ih2

/-- P6: no time respects a set of steps in which some action follows itself. -/
theorem cycle_impossible {steps : List (Nat × Nat)} {a : Nat} (c : Follows steps a a)
    (time : Nat → Nat) : ¬ Respects steps time :=
  fun h => Nat.lt_irrefl _ (c.lt h)

/-- Steps chained head to tail from `a` to `b`, the shape `cycleProof` receives. -/
def Chain (steps : List (Nat × Nat)) : Nat → List (Nat × Nat) → Nat → Prop
  | a, [], b => a = b
  | a, e :: rest, b => e.1 = a ∧ e ∈ steps ∧ Chain steps e.2 rest b

theorem Chain.follows {steps : List (Nat × Nat)} :
    ∀ {a b : Nat} {path : List (Nat × Nat)}, path ≠ [] → Chain steps a path b → Follows steps a b
  | _, _, [], ne, _ => absurd rfl ne
  | _, b, e :: rest, _, ⟨h1, m, c⟩ => by
    subst h1
    cases rest with
    | nil => simp only [Chain] at c; subst c; exact .step m
    | cons e' rest => exact .trans (.step m) (Chain.follows (by simp) c)

/-- P6 for a reported cycle: a nonempty chain of steps that returns to its start. -/
theorem chain_cycle_impossible {steps path : List (Nat × Nat)} {a : Nat} (ne : path ≠ [])
    (c : Chain steps a path a) (time : Nat → Nat) : ¬ Respects steps time :=
  cycle_impossible (c.follows ne) time

theorem countP_le {l : List Nat} {p q : Nat → Bool} (pq : ∀ x, p x = true → q x = true) :
    l.countP p ≤ l.countP q := by
  induction l with
  | nil => simp
  | cons x t ih =>
    simp only [List.countP_cons]
    by_cases hp : p x = true
    · simp [hp, pq x hp]; omega
    · cases hq : q x <;> simp_all <;> omega

theorem countP_lt {l : List Nat} {p q : Nat → Bool} (pq : ∀ x, p x = true → q x = true)
    {a : Nat} (ha : a ∈ l) (hq : q a = true) (hp : p a = false) : l.countP p < l.countP q := by
  induction l with
  | nil => simp at ha
  | cons x t ih =>
    simp only [List.countP_cons]
    rcases List.mem_cons.1 ha with rfl | ha
    · have := countP_le (l := t) pq
      simp [hp, hq]; omega
    · have := ih ha
      by_cases hx : p x = true
      · simp [hx, pq x hx]; omega
      · cases hqx : q x <;> simp_all <;> omega

open Classical in
/-- P7: when no action follows itself, a time exists that respects every step. Each action's
time counts the actions it follows. -/
theorem acyclic_orderable (steps : List (Nat × Nat)) (acyclic : ∀ a, ¬ Follows steps a a) :
    ∃ time, Respects steps time := by
  let actions := steps.map Prod.fst
  refine ⟨fun b => actions.countP fun v => decide (Follows steps v b), ?_⟩
  intro e he
  apply countP_lt (a := e.1)
  · intro v hv
    simp only [decide_eq_true_eq] at hv ⊢
    exact .trans hv (.step he)
  · exact List.mem_map.2 ⟨e, he, rfl⟩
  · simpa using Follows.step he
  · simpa using acyclic e.1

/-- P6 and P7 together: the steps can all run once in order exactly when no action follows
itself. -/
theorem orderable_iff (steps : List (Nat × Nat)) :
    (∃ time, Respects steps time) ↔ ∀ a, ¬ Follows steps a a :=
  ⟨fun ⟨time, h⟩ _ c => cycle_impossible c time h, acyclic_orderable steps⟩

/-! ## P8: the conflict search sees every assignment, for any number of conditions

`analyzeConflicts` numbers the assignments of `n` conditions `0` to `2 ^ n - 1` and reads
condition `j` of scenario `i` as `i & (1 << j)`. -/

/-- The assignment that scenario number `i` stands for. -/
def bits : Nat → Nat → List Bool
  | 0, _ => []
  | n + 1, i => (i % 2 == 1) :: bits n (i / 2)

/-- The scenario number of an assignment. -/
def ofBits : List Bool → Nat
  | [] => 0
  | b :: t => (if b then 1 else 0) + 2 * ofBits t

theorem bits_length : ∀ n i, (bits n i).length = n
  | 0, _ => rfl
  | n + 1, i => by simp [bits, bits_length n]

/-- Condition `j` of scenario `i` is bit `j` of `i`, which `i & (1 << j)` reads. -/
theorem bits_get : ∀ n i j, j < n → (bits n i)[j]? = some ((i / 2 ^ j) % 2 == 1)
  | 0, _, _, h => absurd h (Nat.not_lt_zero _)
  | n + 1, i, 0, _ => by simp [bits]
  | n + 1, i, j + 1, h => by
    simp only [bits, List.getElem?_cons_succ]
    rw [bits_get n (i / 2) j (by omega), Nat.div_div_eq_div_mul, Nat.pow_succ, Nat.mul_comm (2 ^ j)]

theorem ofBits_lt : ∀ xs : List Bool, ofBits xs < 2 ^ xs.length
  | [] => by simp [ofBits]
  | b :: t => by
    have := ofBits_lt t
    simp only [ofBits, List.length_cons, Nat.pow_succ]
    split <;> omega

theorem bits_ofBits : ∀ xs : List Bool, bits xs.length (ofBits xs) = xs
  | [] => rfl
  | b :: t => by
    simp only [List.length_cons, bits, ofBits]
    have h1 : ((if b then 1 else 0) + 2 * ofBits t) % 2 = if b then 1 else 0 := by
      split <;> omega
    have h2 : ((if b then 1 else 0) + 2 * ofBits t) / 2 = ofBits t := by
      split <;> omega
    rw [h1, h2, bits_ofBits t]
    cases b <;> rfl

/-- Every assignment of `n` conditions has a scenario number below `2 ^ n`. -/
theorem bits_complete {n : Nat} {xs : List Bool} (h : xs.length = n) :
    ∃ i < 2 ^ n, bits n i = xs :=
  ⟨ofBits xs, h ▸ ofBits_lt xs, h ▸ bits_ofBits xs⟩

/-- P8: a property of the scenarios, such as a conflict, holds for some assignment exactly
when it holds for some scenario number the search visits. -/
theorem search_complete (n : Nat) (P : List Bool → Prop) :
    (∃ xs : List Bool, xs.length = n ∧ P xs) ↔ ∃ i < 2 ^ n, P (bits n i) := by
  constructor
  · rintro ⟨xs, h, p⟩
    obtain ⟨i, lt, eq⟩ := bits_complete h
    exact ⟨i, lt, eq ▸ p⟩
  · rintro ⟨i, _, p⟩
    exact ⟨bits n i, bits_length n i, p⟩

/-! ## P9: checking files together

`analyzeConflicts` pools every rule with the same scope and action, whatever file it comes
from, and checks the pool as one policy. -/

/-- Another file's rules can only suppress a rule, never bring one back. -/
theorem live_append_left {A B : List (Rule α)} {i : α} {r : Rule α}
    (h : r ∈ live (A ++ B) i) (hr : r ∈ A) : r ∈ live A i := by
  rw [mem_live] at h ⊢
  have ha : r ∈ active A i := mem_active.2 ⟨hr, (mem_active.1 h.1).2⟩
  refine ⟨ha, fun s hs => h.2 s ?_⟩
  have := mem_active.1 hs
  exact mem_active.2 ⟨List.mem_append_left _ this.1, this.2⟩

theorem live_append_right {A B : List (Rule α)} {i : α} {r : Rule α}
    (h : r ∈ live (A ++ B) i) (hr : r ∈ B) : r ∈ live B i := by
  have p : (A ++ B).Perm (B ++ A) := List.perm_append_comm
  have h' : r ∈ live (B ++ A) i := (live_perm p i).mem_iff.1 h
  exact live_append_left h' hr

/-- A rule keeps effect after pooling unless the other file overrides it. -/
theorem live_append_of {A B : List (Rule α)} {i : α} {r : Rule α} (h : r ∈ live A i)
    (keep : ∀ s ∈ active B i, s.rank ≤ r.rank ∨ clash s.norm r.norm = false) :
    r ∈ live (A ++ B) i := by
  rw [mem_live] at h ⊢
  have hr := mem_active.1 h.1
  refine ⟨mem_active.2 ⟨List.mem_append_left _ hr.1, hr.2⟩, fun s hs => ?_⟩
  have hs' := mem_active.1 hs
  rcases List.mem_append.1 hs'.1 with sa | sb
  · exact h.2 s (mem_active.2 ⟨sa, hs'.2⟩)
  · exact keep s (mem_active.2 ⟨sb, hs'.2⟩)

/-- A conflict between two files is a conflict of the pooled policy, and each side also takes
effect in its own file. -/
theorem cross_file_conflict {A B : List (Rule α)} {i : α} {r s : Rule α}
    (hr : r ∈ A) (hs : s ∈ B) (lr : r ∈ live (A ++ B) i) (ls : s ∈ live (A ++ B) i)
    (c : clash r.norm s.norm = true) :
    (review (A ++ B) i true).1 = 2 ∧ r ∈ live A i ∧ s ∈ live B i :=
  ⟨(conflict_iff _ _).2 ⟨r, lr, s, ls, c⟩, live_append_left lr hr, live_append_right ls hs⟩

/-- Checking each file alone is not enough: here the first file conflicts by itself, and a
higher-ranked ban in the second file settles it. -/
theorem pooling_settles :
    let A : List (Rule Nat) := [⟨0, 0, 0, fun _ => true⟩, ⟨1, 0, 1, fun _ => true⟩]
    let B : List (Rule Nat) := [⟨2, 1, 1, fun _ => true⟩]
    (review A 0 true).1 = 2 ∧ (review (A ++ B) 0 true).1 = 0 := by decide

/-! ## P10: a required count and a cap in one interval

A limit allows `maximum` actions per actor and pass, and a requirement asks for `need` of them
in one pass. `inspectInterpretations` reports an excess when `need > maximum`. -/

/-- P10: some sequence of actions meets the requirement and stays within the cap exactly when
`need ≤ maximum`, so every reported excess is a real conflict and no other is missed. -/
theorem count_fits (need maximum : Nat) (k : Nat × Nat) :
    (∃ trace : List (Nat × Nat), need ≤ trace.count k ∧ ∀ j, trace.count j ≤ maximum) ↔
      need ≤ maximum := by
  constructor
  · rintro ⟨trace, h, cap⟩
    exact Nat.le_trans h (cap k)
  · intro h
    refine ⟨List.replicate need k, by simp, fun j => ?_⟩
    rw [List.count_replicate]
    split <;> omega

/-! ## P11: the cycle search finds a cycle exactly when one exists

`findCycle` in `src/cycle-search.ts` runs a depth-first search over the active steps. It keeps
the actions on the current path with the stack depth each entered at, and forgets an action
for good once every step out of it is explored. This is the same search: the path lists those
actions in order, so an action's depth is its index, and `finished` lists the forgotten ones. -/

/-- The steps out of `n`, in the order `Map.groupBy` keeps them. -/
def succs (steps : List (Nat × Nat)) (n : Nat) : List (Nat × Nat) :=
  steps.filter (·.1 == n)

inductive Found
  | cycle (path : List (Nat × Nat))
  | done (finished : List Nat)

/-- The loop over the steps out of one action. Each step is pushed, followed, and popped. -/
def dfsLoop (f : List (Nat × Nat) → List Nat → Nat → Option Found) (stack : List (Nat × Nat)) :
    List (Nat × Nat) → List Nat → Option Found
  | [], finished => some (.done finished)
  | e :: es, finished =>
    match f (stack ++ [e]) finished e.2 with
    | some (.done d) => dfsLoop f stack es d
    | r => r

/-- `visit`. `none` means the fuel ran out, which `findCycle_total` rules out. -/
def dfsVisit (steps : List (Nat × Nat)) :
    Nat → List Nat → List (Nat × Nat) → List Nat → Nat → Option Found
  | 0, _, _, _, _ => none
  | fuel + 1, path, stack, finished, n =>
    if n ∈ path then some (.cycle (stack.drop (path.idxOf n)))
    else if n ∈ finished ∨ succs steps n = [] then some (.done finished)
    else
      match dfsLoop (dfsVisit steps fuel (path ++ [n])) stack (succs steps n) finished with
      | some (.done d) => some (.done (n :: d))
      | r => r

/-- The outer loop over the actions with a step out of them. Visiting a forgotten action does
nothing, so repeating one changes nothing. -/
def dfsRoots (steps : List (Nat × Nat)) (fuel : Nat) :
    List Nat → List Nat → Option (Option (List (Nat × Nat)))
  | [], _ => some none
  | k :: ks, finished =>
    match dfsVisit steps fuel [] [] finished k with
    | some (.done d) => dfsRoots steps fuel ks d
    | some (.cycle c) => some (some c)
    | none => none

def findCycle (steps : List (Nat × Nat)) : Option (Option (List (Nat × Nat))) :=
  dfsRoots steps (steps.length + 1) (steps.map Prod.fst) []

theorem mem_succs {steps : List (Nat × Nat)} {n : Nat} {e : Nat × Nat} :
    e ∈ succs steps n ↔ e ∈ steps ∧ e.1 = n := by
  simp [succs]

theorem succs_ne {steps : List (Nat × Nat)} {e : Nat × Nat} (h : e ∈ steps) :
    succs steps e.1 ≠ [] :=
  List.ne_nil_of_mem (mem_succs.2 ⟨h, rfl⟩)

/-- Every step out of a forgotten action leads to an action forgotten before it, or to one
with no steps out. -/
def Finished (steps : List (Nat × Nat)) : List Nat → Prop
  | [] => True
  | n :: d => Finished steps d ∧ ∀ e ∈ steps, e.1 = n → e.2 ∈ d ∨ succs steps e.2 = []

theorem dfsLoop_done {steps : List (Nat × Nat)} {f} {stack}
    (hf : ∀ s d m d', f s d m = some (.done d') → Finished steps d →
      Finished steps d' ∧ (∃ p, d' = p ++ d) ∧ (m ∈ d' ∨ succs steps m = [])) :
    ∀ {es d d'}, dfsLoop f stack es d = some (.done d') → Finished steps d →
      Finished steps d' ∧ (∃ p, d' = p ++ d) ∧ ∀ e ∈ es, e.2 ∈ d' ∨ succs steps e.2 = []
  | [], d, d', h, fd => by
    simp only [dfsLoop, Option.some.injEq, Found.done.injEq] at h
    subst h
    exact ⟨fd, ⟨[], rfl⟩, by simp⟩
  | e :: es, d, d', h, fd => by
    rcases hfe : f (stack ++ [e]) d e.2 with _ | (_ | x)
    · simp [dfsLoop, hfe] at h
    · simp [dfsLoop, hfe] at h
    · simp only [dfsLoop, hfe] at h
      obtain ⟨fx, ⟨p, rfl⟩, mx⟩ := hf _ _ _ _ hfe fd
      obtain ⟨fd', ⟨q, rfl⟩, all⟩ := dfsLoop_done hf h fx
      refine ⟨fd', ⟨q ++ p, by simp⟩, fun e' he' => ?_⟩
      rcases List.mem_cons.1 he' with rfl | he'
      · rcases mx with m | m
        · exact Or.inl (List.mem_append_right _ m)
        · exact Or.inr m
      · exact all e' he'

theorem dfsVisit_done (steps : List (Nat × Nat)) :
    ∀ fuel {path stack d n d'}, dfsVisit steps fuel path stack d n = some (.done d') →
      Finished steps d →
      Finished steps d' ∧ (∃ p, d' = p ++ d) ∧ (n ∈ d' ∨ succs steps n = [])
  | 0, _, _, _, _, _, h, _ => by simp [dfsVisit] at h
  | fuel + 1, path, stack, d, n, d', h, fd => by
    simp only [dfsVisit] at h
    split at h
    · simp at h
    · split at h
      · rename_i hn
        simp only [Option.some.injEq, Found.done.injEq] at h
        subst h
        exact ⟨fd, ⟨[], rfl⟩, hn⟩
      · rcases hl : dfsLoop (dfsVisit steps fuel (path ++ [n])) stack (succs steps n) d
          with _ | (_ | x)
        · simp [hl] at h
        · simp [hl] at h
        · simp only [hl, Option.some.injEq, Found.done.injEq] at h
          subst h
          obtain ⟨fx, ⟨p, rfl⟩, all⟩ :=
            dfsLoop_done (fun _ _ _ _ h' => dfsVisit_done steps fuel h') hl fd
          exact ⟨⟨fx, fun e he he1 => all e (mem_succs.2 ⟨he, he1⟩)⟩, ⟨n :: p, rfl⟩,
            Or.inl (List.mem_cons_self ..)⟩

theorem dfsRoots_none (steps : List (Nat × Nat)) (fuel : Nat) :
    ∀ {ks d}, dfsRoots steps fuel ks d = some none → Finished steps d →
      ∃ D, Finished steps D ∧ (∃ p, D = p ++ d) ∧ ∀ k ∈ ks, k ∈ D ∨ succs steps k = []
  | [], d, _, fd => ⟨d, fd, ⟨[], rfl⟩, by simp⟩
  | k :: ks, d, h, fd => by
    rcases hv : dfsVisit steps fuel [] [] d k with _ | (_ | x)
    · simp [dfsRoots, hv] at h
    · simp [dfsRoots, hv] at h
    · simp only [dfsRoots, hv] at h
      obtain ⟨fx, ⟨p, rfl⟩, mk⟩ := dfsVisit_done steps fuel hv fd
      obtain ⟨D, fD, ⟨q, rfl⟩, all⟩ := dfsRoots_none steps fuel h fx
      refine ⟨_, fD, ⟨q ++ p, by simp⟩, fun k' hk => ?_⟩
      rcases List.mem_cons.1 hk with rfl | hk
      · rcases mk with m | m
        · exact Or.inl (List.mem_append_right _ m)
        · exact Or.inr m
      · exact all k' hk

theorem le_sum_map {r : Nat → Nat} : ∀ {d : List Nat} {y : Nat}, y ∈ d → r y ≤ (d.map r).sum
  | [], _, h => absurd h List.not_mem_nil
  | a :: d, y, h => by
    simp only [List.map_cons, List.sum_cons]
    rcases List.mem_cons.1 h with rfl | h
    · omega
    · have := le_sum_map (r := r) h
      omega

/-- The forgotten actions can be ranked so that every step between them goes down. -/
theorem Finished.rank {steps : List (Nat × Nat)} : ∀ {D : List Nat}, Finished steps D →
    ∃ r : Nat → Nat, ∀ e ∈ steps, e.1 ∈ D → succs steps e.2 ≠ [] → e.2 ∈ D ∧ r e.2 < r e.1
  | [], _ => ⟨fun _ => 0, fun _ _ h => absurd h List.not_mem_nil⟩
  | n :: d, ⟨fd, hn⟩ => by
    obtain ⟨r, hr⟩ := Finished.rank fd
    refine ⟨fun x => if x ∈ d then r x else (d.map r).sum + 1, fun e he h1 live => ?_⟩
    by_cases hd : e.1 ∈ d
    · obtain ⟨m, lt⟩ := hr e he hd live
      refine ⟨List.mem_cons_of_mem _ m, ?_⟩
      simp only [m, hd, ↓reduceIte]
      exact lt
    · have en : e.1 = n := (List.mem_cons.1 h1).resolve_right hd
      have m : e.2 ∈ d := (hn e he en).resolve_right live
      refine ⟨List.mem_cons_of_mem _ m, ?_⟩
      simp only [m, hd, ↓reduceIte]
      have := le_sum_map (r := r) m
      omega

theorem Follows.live {steps : List (Nat × Nat)} {a b : Nat} (f : Follows steps a b) :
    succs steps a ≠ [] := by
  induction f with
  | step m => exact succs_ne m
  | trans _ _ ih _ => exact ih

theorem Follows.down {steps : List (Nat × Nat)} {D : List Nat} {r : Nat → Nat}
    (hr : ∀ e ∈ steps, e.1 ∈ D → succs steps e.2 ≠ [] → e.2 ∈ D ∧ r e.2 < r e.1)
    (all : ∀ e ∈ steps, e.1 ∈ D) {a b : Nat} (f : Follows steps a b) :
    succs steps b ≠ [] → r b < r a := by
  induction f with
  | step m => exact fun live => (hr _ m (all _ m) live).2
  | trans _ g ih1 ih2 => exact fun live => Nat.lt_trans (ih2 live) (ih1 g.live)

/-- No cycle is missed: when the search reports none, no action follows itself. -/
theorem findCycle_complete {steps : List (Nat × Nat)} (h : findCycle steps = some none)
    (a : Nat) : ¬ Follows steps a a := fun c => by
  obtain ⟨D, fD, _, cover⟩ := dfsRoots_none steps _ h trivial
  obtain ⟨r, hr⟩ := fD.rank
  have all : ∀ e ∈ steps, e.1 ∈ D := fun e he =>
    (cover e.1 (List.mem_map_of_mem he)).resolve_right (succs_ne he)
  exact Nat.lt_irrefl _ (c.down hr all c.live)

theorem Chain.snoc {steps : List (Nat × Nat)} {e : Nat × Nat} (he : e ∈ steps) :
    ∀ {a b : Nat} {l : List (Nat × Nat)}, Chain steps a l b → e.1 = b →
      Chain steps a (l ++ [e]) e.2
  | _, _, [], h, e1 => ⟨e1.trans h.symm, he, rfl⟩
  | _, _, _ :: _, ⟨h1, h2, h3⟩, e1 => ⟨h1, h2, Chain.snoc he h3 e1⟩

/-- How the search reaches `n`: each action on the path is followed by the step pushed when
the search left it. -/
inductive Trail (steps : List (Nat × Nat)) : List Nat → List (Nat × Nat) → Nat → Prop
  | root (n : Nat) : Trail steps [] [] n
  | push {path stack m e} : Trail steps path stack m → e ∈ steps → e.1 = m →
      Trail steps (path ++ [m]) (stack ++ [e]) e.2

theorem Trail.length {steps : List (Nat × Nat)} {path stack n}
    (t : Trail steps path stack n) : path.length = stack.length := by
  induction t with
  | root => rfl
  | push _ _ _ ih => simp [ih]

theorem idxOf_append_mem {x : Nat} :
    ∀ {l : List Nat} (r : List Nat), x ∈ l → (l ++ r).idxOf x = l.idxOf x
  | [], _, h => absurd h List.not_mem_nil
  | a :: l, r, h => by
    simp only [List.cons_append, List.idxOf_cons]
    split
    · rfl
    · rename_i ne
      have : x ∈ l := (List.mem_cons.1 h).resolve_left fun e => ne (by simp [e])
      rw [idxOf_append_mem r this]

theorem idxOf_append_last {x : Nat} : ∀ {l : List Nat}, x ∉ l → (l ++ [x]).idxOf x = l.length
  | [], _ => by simp
  | a :: l, h => by
    simp only [List.cons_append, List.idxOf_cons, List.length_cons]
    have ne : (a == x) = false := by
      simp only [beq_eq_false_iff_ne]
      exact fun e => h (e ▸ List.mem_cons_self ..)
    simp only [ne, Bool.false_eq_true, ↓reduceIte]
    rw [idxOf_append_last fun m => h (List.mem_cons_of_mem _ m)]

/-- The part of the stack pushed since the search entered `x` is a nonempty chain of steps
from `x` to where the search is now. -/
theorem Trail.chain {steps : List (Nat × Nat)} {path stack n} (t : Trail steps path stack n)
    {x : Nat} (hx : x ∈ path) :
    stack.drop (path.idxOf x) ≠ [] ∧ Chain steps x (stack.drop (path.idxOf x)) n := by
  induction t with
  | root => exact absurd hx List.not_mem_nil
  | @push path stack m e t he e1 ih =>
    have len := t.length
    by_cases hp : x ∈ path
    · have lt := List.idxOf_lt_length_of_mem hp
      rw [idxOf_append_mem _ hp, List.drop_append_of_le_length (by omega)]
      exact ⟨by simp, (ih hp).2.snoc he e1⟩
    · have xm : x = m := List.mem_singleton.1 ((List.mem_append.1 hx).resolve_left hp)
      subst xm
      rw [idxOf_append_last hp, len, List.drop_append_of_le_length (Nat.le_refl _),
        List.drop_length]
      exact ⟨by simp, e1, he, rfl⟩

theorem dfsLoop_cycle {f : List (Nat × Nat) → List Nat → Nat → Option Found} {stack} :
    ∀ {es d c}, dfsLoop f stack es d = some (.cycle c) →
      ∃ e ∈ es, ∃ d', f (stack ++ [e]) d' e.2 = some (.cycle c)
  | [], _, _, h => by simp [dfsLoop] at h
  | e :: es, d, c, h => by
    rcases hfe : f (stack ++ [e]) d e.2 with _ | (c' | x)
    · simp [dfsLoop, hfe] at h
    · simp only [dfsLoop, hfe] at h
      exact ⟨e, List.mem_cons_self .., _, hfe.trans h⟩
    · simp only [dfsLoop, hfe] at h
      obtain ⟨e', he', d', h'⟩ := dfsLoop_cycle h
      exact ⟨e', List.mem_cons_of_mem _ he', d', h'⟩

/-- A cycle `visit` returns is a nonempty chain of steps that ends where it starts. -/
theorem dfsVisit_cycle (steps : List (Nat × Nat)) :
    ∀ fuel {path stack d n c}, Trail steps path stack n →
      dfsVisit steps fuel path stack d n = some (.cycle c) →
      c ≠ [] ∧ ∃ a, Chain steps a c a
  | 0, _, _, _, _, _, _, h => by simp [dfsVisit] at h
  | fuel + 1, path, stack, d, n, c, t, h => by
    simp only [dfsVisit] at h
    split at h
    · rename_i m
      simp only [Option.some.injEq, Found.cycle.injEq] at h
      subst h
      exact ⟨(t.chain m).1, n, (t.chain m).2⟩
    · split at h
      · simp at h
      · rcases hl : dfsLoop (dfsVisit steps fuel (path ++ [n])) stack (succs steps n) d
          with _ | (c' | x)
        · simp [hl] at h
        · simp only [hl, Option.some.injEq, Found.cycle.injEq] at h
          subst h
          obtain ⟨e, he, d', h'⟩ := dfsLoop_cycle hl
          obtain ⟨he, e1⟩ := mem_succs.1 he
          exact dfsVisit_cycle steps fuel (t.push he e1) h'
        · simp [hl] at h

theorem dfsRoots_cycle (steps : List (Nat × Nat)) (fuel : Nat) :
    ∀ {ks d c}, dfsRoots steps fuel ks d = some (some c) → c ≠ [] ∧ ∃ a, Chain steps a c a
  | [], _, _, h => by simp [dfsRoots] at h
  | k :: ks, d, c, h => by
    rcases hv : dfsVisit steps fuel [] [] d k with _ | (c' | x)
    · simp [dfsRoots, hv] at h
    · simp only [dfsRoots, hv, Option.some.injEq] at h
      exact h ▸ dfsVisit_cycle steps fuel (Trail.root k) hv
    · simp only [dfsRoots, hv] at h
      exact dfsRoots_cycle steps fuel h

/-- The cycle the search reports is a well-formed loop: one or more steps from the policy,
each starting where the previous one ends, and the last ending where the first starts. -/
theorem findCycle_loop {steps c : List (Nat × Nat)} (h : findCycle steps = some (some c)) :
    c ≠ [] ∧ ∃ a, Chain steps a c a :=
  dfsRoots_cycle steps _ h

/-- So a reported cycle is itself a proof that the steps cannot all run once in order. -/
theorem findCycle_blocks {steps c : List (Nat × Nat)} (h : findCycle steps = some (some c))
    (time : Nat → Nat) : ¬ Respects steps time :=
  let ⟨ne, _, ch⟩ := findCycle_loop h
  chain_cycle_impossible ne ch time

theorem length_le_of_nodup : ∀ {l k : List Nat}, l.Nodup → (∀ x ∈ l, x ∈ k) →
    l.length ≤ k.length
  | [], _, _, _ => Nat.zero_le _
  | a :: l, k, nd, sub => by
    have ha : a ∈ k := sub a (List.mem_cons_self ..)
    have nd' := List.nodup_cons.1 nd
    have := length_le_of_nodup (k := k.erase a) nd'.2 fun x hx =>
      (List.mem_erase_of_ne fun e => nd'.1 (by rw [← e]; exact hx)).2 (sub x (List.mem_cons_of_mem _ hx))
    rw [List.length_erase_of_mem ha] at this
    have := List.length_pos_of_mem ha
    simp only [List.length_cons]
    omega

theorem dfsLoop_total {f : List (Nat × Nat) → List Nat → Nat → Option Found} {stack}
    (hf : ∀ s d m, f s d m ≠ none) : ∀ {es d}, dfsLoop f stack es d ≠ none
  | [], _ => by simp [dfsLoop]
  | e :: es, d => by
    rcases hfe : f (stack ++ [e]) d e.2 with _ | (_ | x)
    · exact absurd hfe (hf _ _ _)
    · simp [dfsLoop, hfe]
    · simp only [dfsLoop, hfe]
      exact dfsLoop_total hf

/-- The path never repeats an action and only holds actions with a step out, so its length
bounds how deep the search goes. -/
theorem dfsVisit_total (steps : List (Nat × Nat)) :
    ∀ fuel {path stack d n}, path.Nodup → (∀ x ∈ path, x ∈ steps.map Prod.fst) →
      steps.length < fuel + path.length → dfsVisit steps fuel path stack d n ≠ none
  | 0, path, _, _, _, nd, sub, lt => by
    have := length_le_of_nodup nd sub
    simp only [List.length_map] at this
    omega
  | fuel + 1, path, stack, d, n, nd, sub, lt => by
    simp only [dfsVisit]
    split
    · simp
    · rename_i hp
      split
      · simp
      · rename_i hn
        have live : succs steps n ≠ [] := fun h => hn (Or.inr h)
        obtain ⟨e, he⟩ := List.exists_mem_of_ne_nil _ live
        obtain ⟨he, e1⟩ := mem_succs.1 he
        have nd' : (path ++ [n]).Nodup := by
          rw [List.nodup_append]
          exact ⟨nd, List.nodup_cons.2 ⟨List.not_mem_nil, List.nodup_nil⟩,
            fun x hx y hy => by rw [List.mem_singleton.1 hy]; exact fun h => hp (h ▸ hx)⟩
        have sub' : ∀ x ∈ path ++ [n], x ∈ steps.map Prod.fst := fun x hx => by
          rcases List.mem_append.1 hx with hx | hx
          · exact sub x hx
          · rw [List.mem_singleton.1 hx, ← e1]
            exact List.mem_map_of_mem he
        have len : steps.length < fuel + (path ++ [n]).length := by
          simp only [List.length_append, List.length_singleton]
          omega
        have hl := dfsLoop_total (stack := stack) (es := succs steps n) (d := d)
          fun s d' m => dfsVisit_total steps fuel (stack := s) (d := d') (n := m) nd' sub' len
        rcases hl' : dfsLoop (dfsVisit steps fuel (path ++ [n])) stack (succs steps n) d
          with _ | (_ | x)
        · exact absurd hl' hl
        · simp
        · simp

theorem dfsRoots_total (steps : List (Nat × Nat)) :
    ∀ {ks d}, dfsRoots steps (steps.length + 1) ks d ≠ none
  | [], _ => by simp [dfsRoots]
  | k :: ks, d => by
    have hv := dfsVisit_total steps (steps.length + 1) (path := []) (stack := []) (d := d)
      (n := k) List.nodup_nil (fun _ h => absurd h List.not_mem_nil) (by simp)
    rcases h : dfsVisit steps (steps.length + 1) [] [] d k with _ | (_ | x)
    · exact absurd h hv
    · simp [dfsRoots, h]
    · simp only [dfsRoots, h]
      exact dfsRoots_total steps

/-- The search always finishes: the depth never exceeds the number of steps. -/
theorem findCycle_total (steps : List (Nat × Nat)) : findCycle steps ≠ none :=
  dfsRoots_total steps

/-- P11: the search reports no cycle exactly when no action follows itself, and so, by P6 and
P7, exactly when the steps can all run once in order. -/
theorem findCycle_iff (steps : List (Nat × Nat)) :
    findCycle steps = some none ↔ ∀ a, ¬ Follows steps a a := by
  refine ⟨fun h => findCycle_complete h, fun acyclic => ?_⟩
  rcases h : findCycle steps with _ | (_ | c)
  · exact absurd h (findCycle_total steps)
  · rfl
  · obtain ⟨ne, a, c⟩ := findCycle_loop h
    exact absurd (c.follows ne) (acyclic a)

theorem findCycle_orderable (steps : List (Nat × Nat)) :
    findCycle steps = some none ↔ ∃ time, Respects steps time :=
  (findCycle_iff steps).trans (orderable_iff steps).symm

/-! ## P12: how clauses are grouped before pooling

`analyzeConflicts` gives each clause the key `[scope === undefined, scope ?? entryId, action]`
and checks each group of equal keys as one policy. `scope` is the shared scope that the
caller's `scope` option returns, if any, and `entry` is the prompt entry the clause comes from. -/

structure Clause where
  entry : String
  scope : Option String
  action : String

def poolKey (c : Clause) : Bool × String × String :=
  (c.scope.isNone, c.scope.getD c.entry, c.action)

/-- Two clauses share a pool exactly when they have the same action and the same shared
scope, or no shared scope and the same entry. -/
theorem poolKey_eq_iff (c d : Clause) :
    poolKey c = poolKey d ↔
      c.action = d.action ∧ c.scope = d.scope ∧ (c.scope = none → c.entry = d.entry) := by
  rcases c with ⟨ce, _ | cs, ca⟩ <;> rcases d with ⟨de, _ | ds, da⟩ <;>
    simp [poolKey, and_comm]

/-- A shared scope pools clauses from different files. -/
theorem pool_across_files {c d : Clause} {s : String} (hc : c.scope = some s)
    (hd : d.scope = some s) (ha : c.action = d.action) : poolKey c = poolKey d :=
  (poolKey_eq_iff c d).2 ⟨ha, hc.trans hd.symm, fun h => absurd (hc.symm.trans h) (by simp)⟩

/-- A clause without a shared scope never joins a scope, even when its entry has the scope's
name. -/
theorem unscoped_apart {c d : Clause} (hc : c.scope = none) (hd : d.scope ≠ none) :
    poolKey c ≠ poolKey d :=
  fun h => hd (((poolKey_eq_iff c d).1 h).2.1 ▸ hc)

/-- The keys in order of first appearance, as `Map.groupBy` keeps them. -/
def keysOf {X K : Type} [DecidableEq K] (key : X → K) : List X → List K
  | [] => []
  | x :: xs => key x :: (keysOf key xs).filter (· ≠ key x)

/-- `Map.groupBy`: one group per key, holding the items with that key in their order. -/
def groupsOf {X K : Type} [DecidableEq K] (key : X → K) (xs : List X) : List (K × List X) :=
  (keysOf key xs).map fun k => (k, xs.filter (key · = k))

theorem mem_keysOf {X K : Type} [DecidableEq K] {key : X → K} {k : K} :
    ∀ {xs : List X}, k ∈ keysOf key xs ↔ ∃ x ∈ xs, key x = k
  | [] => by simp [keysOf]
  | x :: xs => by
    simp only [keysOf, List.mem_cons, List.mem_filter, mem_keysOf, decide_eq_true_eq,
      exists_eq_or_imp]
    by_cases h : k = key x
    · subst h; simp
    · simp [h, Ne.symm h]

/-- Grouping is a partition: each clause is in exactly one group, the one of its key. -/
theorem groupsOf_partition {X K : Type} [DecidableEq K] (key : X → K) (xs : List X) {x : X}
    (hx : x ∈ xs) :
    (key x, xs.filter (key · = key x)) ∈ groupsOf key xs ∧
      ∀ g ∈ groupsOf key xs, x ∈ g.2 → g = (key x, xs.filter (key · = key x)) := by
  refine ⟨List.mem_map.2 ⟨key x, mem_keysOf.2 ⟨x, hx, rfl⟩, rfl⟩, fun g hg hxg => ?_⟩
  obtain ⟨k, _, rfl⟩ := List.mem_map.1 hg
  have : key x = k := by simpa using (List.mem_filter.1 hxg).2
  subst this
  rfl

/-- A rule of the whole set of files, applying only to scenarios of its own pool. -/
def inPool {K : Type} [DecidableEq K] (r : K × Rule α) : Rule (K × α) :=
  { id := r.2.id, rank := r.2.rank, norm := r.2.norm,
    applies := fun s => decide (s.1 = r.1) && r.2.applies s.2 }

/-- The rules of pool `k`. -/
def pool {K : Type} [DecidableEq K] (k : K) (rules : List (K × Rule α)) : List (Rule α) :=
  (rules.filter fun r => decide (r.1 = k)).map (·.2)

theorem active_inPool {K : Type} [DecidableEq K] (k : K) (i : α) :
    ∀ rules : List (K × Rule α),
      active (rules.map inPool) (k, i) = (active (pool k rules) i).map fun r => inPool (k, r)
  | [] => rfl
  | r :: rules => by
    have ih := active_inPool k i rules
    simp only [active, pool] at ih ⊢
    by_cases h : r.1 = k
    · obtain ⟨k', r'⟩ := r
      simp only at h
      subst h
      by_cases a : r'.applies i <;> simp [inPool, a, ih]
    · have h' : ¬ k = r.1 := fun e => h e.symm
      simp [inPool, h, h', ih]

/-- P12: checking each pool alone gives the same status and the same effective rules as
checking every file's rules together, with each rule applying only to its own pool. So
grouping by key neither loses a conflict nor invents one. -/
theorem review_pool {K : Type} [DecidableEq K] (rules : List (K × Rule α)) (k : K) (i : α)
    (scope : Bool) :
    review (rules.map inPool) (k, i) scope = review (pool k rules) i scope := by
  rw [review_eq, review_eq]
  unfold live
  rw [active_inPool]
  simp [List.filter_map, List.any_map, List.all_map, List.map_map, Function.comp_def, inPool]

/-! ## P13: the pool keys never collide

The key is the text `JSON.stringify` makes of `[flag, name, action]`. A JavaScript string is a
list of code points, where a surrogate without its partner counts as its own code point, as
`[...s]` reads it. `JSON.stringify` writes `"` and `\` with a backslash, uses `\b \f \n \r \t`
for those controls, `\u` and four lowercase hex digits for the other controls and for lone
surrogates, and copies every other code point. -/

def hexDigit (n : Nat) : Nat := if n < 10 then 48 + n else 87 + n

def unhex (h : Nat) : Nat := if h < 58 then h - 48 else h - 87

def hex4 (n : Nat) : List Nat :=
  [hexDigit (n / 4096 % 16), hexDigit (n / 256 % 16), hexDigit (n / 16 % 16), hexDigit (n % 16)]

/-- How `JSON.stringify` writes one code point inside a string. -/
def escapeCode (c : Nat) : List Nat :=
  if c = 34 then [92, 34]
  else if c = 92 then [92, 92]
  else if c = 8 then [92, 98]
  else if c = 12 then [92, 102]
  else if c = 10 then [92, 110]
  else if c = 13 then [92, 114]
  else if c = 9 then [92, 116]
  else if c < 32 ∨ (55296 ≤ c ∧ c < 57344) then 92 :: 117 :: hex4 c
  else [c]

def quote (s : List Nat) : List Nat := 34 :: s.flatMap escapeCode ++ [34]

/-- `JSON.stringify([flag, name, action])`. -/
def keyJson (b : Bool) (name action : List Nat) : List Nat :=
  91 :: (if b then [116, 114, 117, 101] else [102, 97, 108, 115, 101]) ++
    44 :: quote name ++ 44 :: quote action ++ [93]

/-- The length of the escape at the front of a text. -/
def escLen : List Nat → Nat
  | a :: b :: _ => if a = 92 then (if b = 117 then 6 else 2) else 1
  | _ => 1

/-- Reads back one complete escape. -/
def decodeEsc : List Nat → Option Nat
  | [c] => some c
  | [_, e] => some (if e = 98 then 8 else if e = 102 then 12 else if e = 110 then 10
      else if e = 114 then 13 else if e = 116 then 9 else e)
  | [_, _, a, b, c, d] => some (4096 * unhex a + 256 * unhex b + 16 * unhex c + unhex d)
  | _ => none

theorem unhex_hexDigit : ∀ x < 16, unhex (hexDigit x) = x := by decide

theorem decodeEsc_escapeCode (c : Nat) : decodeEsc (escapeCode c) = some c := by
  unfold escapeCode
  split
  · subst_vars; rfl
  split
  · subst_vars; rfl
  split
  · subst_vars; rfl
  split
  · subst_vars; rfl
  split
  · subst_vars; rfl
  split
  · subst_vars; rfl
  split
  · subst_vars; rfl
  split
  · rename_i h
    have lt : c < 65536 := by omega
    simp only [hex4, decodeEsc, Option.some.injEq]
    rw [unhex_hexDigit _ (Nat.mod_lt _ (by decide)), unhex_hexDigit _ (Nat.mod_lt _ (by decide)),
      unhex_hexDigit _ (Nat.mod_lt _ (by decide)), unhex_hexDigit _ (Nat.mod_lt _ (by decide))]
    omega
  · rfl

/-- Every escape starts with a backslash, except a copied code point, which is neither a
backslash nor a quote. -/
theorem escapeCode_shape (c : Nat) :
    (escapeCode c = [c] ∧ c ≠ 92 ∧ c ≠ 34) ∨
      ∃ e r, escapeCode c = 92 :: e :: r ∧ ((e = 117 ∧ r.length = 4) ∨ (e ≠ 117 ∧ r = [])) := by
  unfold escapeCode
  repeat' split
  all_goals first
    | exact Or.inr ⟨_, _, rfl, Or.inr ⟨by decide, rfl⟩⟩
    | exact Or.inr ⟨_, _, rfl, Or.inl ⟨rfl, rfl⟩⟩
    | exact Or.inl ⟨rfl, by omega, by omega⟩

theorem escLen_escapeCode (c : Nat) (X : List Nat) :
    escLen (escapeCode c ++ X) = (escapeCode c).length := by
  rcases escapeCode_shape c with ⟨h, h92, _⟩ | ⟨e, r, h, ⟨rfl, len⟩ | ⟨ne, rfl⟩⟩
  · rw [h]
    cases X <;> simp [escLen, h92]
  · rw [h]
    simp [escLen, len]
  · rw [h]
    simp [escLen, ne]

theorem escapeCode_head (c : Nat) (X : List Nat) :
    ∃ d r, escapeCode c ++ X = d :: r ∧ d ≠ 34 := by
  rcases escapeCode_shape c with ⟨h, _, h34⟩ | ⟨e, r, h, _⟩
  · exact ⟨c, X, by rw [h]; rfl, h34⟩
  · exact ⟨92, _, by rw [h]; rfl, by decide⟩

/-- The escapes form a prefix code: one escape followed by anything determines both. -/
theorem escapeCode_inj {c c' : Nat} {X Y : List Nat}
    (h : escapeCode c ++ X = escapeCode c' ++ Y) : c = c' ∧ X = Y := by
  have len : (escapeCode c).length = (escapeCode c').length := by
    rw [← escLen_escapeCode c X, ← escLen_escapeCode c' Y, h]
  obtain ⟨e, xy⟩ := List.append_inj h len
  refine ⟨?_, xy⟩
  have := decodeEsc_escapeCode c
  rw [e, decodeEsc_escapeCode c'] at this
  exact (Option.some.inj this).symm

/-- The closing quote of a string is the first quote that is not escaped. -/
theorem body_inj : ∀ {s s' r r' : List Nat},
    s.flatMap escapeCode ++ 34 :: r = s'.flatMap escapeCode ++ 34 :: r' → s = s' ∧ r = r'
  | [], [], _, _, h => ⟨rfl, (List.cons.inj h).2⟩
  | [], c' :: s', r, r', h => by
    obtain ⟨d, q, hq, ne⟩ := escapeCode_head c' (s'.flatMap escapeCode ++ 34 :: r')
    simp only [List.flatMap_nil, List.nil_append, List.flatMap_cons, List.append_assoc] at h
    rw [hq] at h
    exact absurd (List.cons.inj h).1.symm ne
  | c :: s, [], r, r', h => by
    obtain ⟨d, q, hq, ne⟩ := escapeCode_head c (s.flatMap escapeCode ++ 34 :: r)
    simp only [List.flatMap_nil, List.nil_append, List.flatMap_cons, List.append_assoc] at h
    rw [hq] at h
    exact absurd (List.cons.inj h).1 ne
  | c :: s, c' :: s', r, r', h => by
    simp only [List.flatMap_cons, List.append_assoc] at h
    obtain ⟨rfl, rest⟩ := escapeCode_inj h
    obtain ⟨rfl, rfl⟩ := body_inj rest
    exact ⟨rfl, rfl⟩

/-- P13: two keys have the same text exactly when they have the same flag, name and action,
for any JavaScript strings, lone surrogates included. -/
theorem keyJson_inj {b b' : Bool} {s s' t t' : List Nat} :
    keyJson b s t = keyJson b' s' t' ↔ b = b' ∧ s = s' ∧ t = t' := by
  refine ⟨fun h => ?_, fun ⟨rfl, rfl, rfl⟩ => rfl⟩
  cases b <;> cases b' <;> simp only [keyJson, quote, List.append_assoc,
    List.cons_append, List.nil_append, List.cons.injEq, true_and, Bool.false_eq_true,
    ↓reduceIte] at h
  all_goals first
    | exact absurd h.1 (by decide)
    | obtain ⟨rfl, -⟩ := body_inj h
      have h := List.append_cancel_left h
      simp only [List.cons.injEq, true_and] at h
      obtain ⟨rfl, -⟩ := body_inj h
      exact ⟨rfl, rfl, rfl⟩

/-- The text of a clause's key, for names written in Lean strings. -/
def jsonKey (c : Clause) : List Nat :=
  keyJson c.scope.isNone ((c.scope.getD c.entry).toList.map Char.toNat)
    (c.action.toList.map Char.toNat)

theorem codes_inj {s t : String} (h : s.toList.map Char.toNat = t.toList.map Char.toNat) :
    s = t :=
  String.toList_inj.1 (List.map_inj_right (fun _ _ e => Char.toNat_inj.1 e) |>.1 h)

/-- So the text key groups exactly as `poolKey` does. -/
theorem jsonKey_eq_iff (c d : Clause) : jsonKey c = jsonKey d ↔ poolKey c = poolKey d := by
  simp only [jsonKey, keyJson_inj, poolKey, Prod.mk.injEq]
  exact ⟨fun ⟨b, n, a⟩ => ⟨b, codes_inj n, codes_inj a⟩, fun ⟨b, n, a⟩ => ⟨b, n ▸ rfl, a ▸ rfl⟩⟩

end Kernel
