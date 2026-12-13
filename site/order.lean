def bits : List Bool := []
def holds (guard : List (Nat × Bool)) : Bool :=
  guard.all fun (i, b) => bits[i]? == some b

theorem enabled : [(holds [] && !([].any holds)),(holds [] && !([].any holds))].all id = true := by decide
theorem impossible (time : Nat → Nat) (h0 : time 0 < time 1) (h1 : time 1 < time 0) : False :=
  Nat.lt_irrefl _ (Nat.lt_trans h0 h1)
