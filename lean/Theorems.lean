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

end Kernel
