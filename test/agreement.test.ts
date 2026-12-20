import assert from "node:assert/strict";
import test from "node:test";
import { compareReadings, type AgreementReading } from "../src/index.ts";
import { quotedAtoms } from "../src/verification.ts";

type Condition = AgreementReading["conditions"][number];

const reading = (
  norm: AgreementReading["norm"],
  conditions: Condition[],
  extra: Partial<AgreementReading> = {},
): AgreementReading => ({ norm, action: "publish the draft", conditions, ...extra });
const when = (atom: string, positive: boolean, rest: Partial<Condition> = {}): Condition => ({
  atom,
  positive,
  ...rest,
});

// An independent evaluator: alternatives share an anyOf number, all other conditions must hold.
function applies(r: AgreementReading, atoms: Record<string, boolean>) {
  const holds = (c: Condition) => atoms[c.atom] === c.positive;
  const groups = Map.groupBy(r.conditions, (c, i) => c.anyOf ?? `own-${i}`);
  return [...groups.values()].every((group) => group.some(holds));
}
const says = (r: AgreementReading, atoms: Record<string, boolean>) =>
  applies(r, atoms) ? JSON.stringify([r.norm, r.action, r.frequency, r.temporal]) : null;

function assertSeparates(a: AgreementReading, b: AgreementReading) {
  const result = compareReadings(a, b);
  assert.equal(result.equal, false);
  assert.ok("scenario" in result);
  const { atoms } = result.scenario;
  assert.notEqual(says(a, atoms), says(b, atoms));
  return result.scenario;
}

test("readings that say the same thing agree, whichever comes first", () => {
  const a = reading("mustNot", [when("approved", false)]);
  assert.deepEqual(compareReadings(a, structuredClone(a)), { equal: true });
  const unless = reading("mustNot", [{ ...when("approved", false), exception: true } as Condition]);
  assert.deepEqual(compareReadings(unless, a), { equal: true });
  assert.deepEqual(compareReadings(a, unless), { equal: true });
  assert.deepEqual(compareReadings(reading("must", []), reading("must", [])), { equal: true });
});

test("a paraphrase of a condition agrees when the quotes overlap in the text", () => {
  // "Publish the draft only if the review is approved."
  const short = reading("mustNot", [when("approved", false, { start: 40, end: 48 })]);
  const long = reading("mustNot", [when("the review is approved", false, { start: 26, end: 48 })]);
  assert.deepEqual(compareReadings(short, long), { equal: true });
  assert.deepEqual(compareReadings(long, short), { equal: true });
  const elsewhere = reading("mustNot", [when("the review is approved", false, { start: 0, end: 7 })]);
  assert.equal(compareReadings(short, elsewhere).equal, false);
  const unranged = reading("mustNot", [when("the review is approved", false)]);
  assert.equal(compareReadings(short, unranged).equal, false);
  assert.deepEqual(compareReadings(unranged, structuredClone(unranged)), { equal: true });
});

test("a different norm disagrees where the condition holds", () => {
  const a = reading("must", [when("urgent", true)]);
  const b = reading("mustNot", [when("urgent", true)]);
  const scenario = assertSeparates(a, b);
  assert.deepEqual(scenario, {
    atoms: { urgent: true },
    a: { applies: true, norm: "must", action: "publish the draft" },
    b: { applies: true, norm: "mustNot", action: "publish the draft" },
  });
  assertSeparates(b, a);
});

test("flipping an exception disagrees where only one reading applies", () => {
  const unlessApproved = reading("mustNot", [when("approved", false)]);
  const ifApproved = reading("mustNot", [when("approved", true)]);
  const scenario = assertSeparates(unlessApproved, ifApproved);
  assert.equal(scenario.a.applies, !scenario.b.applies);
  assertSeparates(ifApproved, unlessApproved);
  const extra = reading("mustNot", [when("approved", false), when("urgent", true)]);
  assert.deepEqual(assertSeparates(unlessApproved, extra).atoms, { approved: false, urgent: false });
});

test("alternatives, frequency, timing and the action all count", () => {
  const either = reading("must", [
    when("a", true, { anyOf: 0 }),
    when("b", true, { anyOf: 0 }),
  ]);
  const both = reading("must", [when("a", true), when("b", true)]);
  assertSeparates(either, both);
  assert.deepEqual(
    compareReadings(either, reading("must", [when("b", true, { anyOf: 3 }), when("a", true, { anyOf: 3 })])),
    { equal: true },
  );
  assertSeparates(both, { ...both, frequency: "always" });
  const after = { relation: "after", action: "review", event: false };
  assertSeparates(both, { ...both, temporal: after });
  assertSeparates({ ...both, temporal: after }, { ...both, temporal: { ...after, relation: "before" } });
  assertSeparates(both, { ...both, action: "publish the report" });
  assert.deepEqual(compareReadings(both, { ...both, action: " publish   the draft " }), { equal: true });
});

test("rules that never apply together agree on everything else", () => {
  const never = (norm: AgreementReading["norm"]) =>
    reading(norm, [when("x", true), when("x", false)]);
  assert.deepEqual(compareReadings(never("must"), never("mustNot")), { equal: true });
});

test("more than eight distinct conditions are not compared", () => {
  const many = (prefix: string) =>
    reading("must", Array.from({ length: 5 }, (_, i) => when(prefix + i, true)));
  assert.deepEqual(compareReadings(many("a"), many("a")), { equal: true });
  assert.deepEqual(compareReadings(many("a"), many("b")), { equal: false, reason: "too many atoms" });
});

test("a scenario always separates two readings that disagree", () => {
  let seed = 7;
  const random = (n: number) => {
    seed = (seed * 1103515245 + 12345) % 2 ** 31;
    return Math.floor((seed / 2 ** 31) * n);
  };
  const atoms = ["a", "b", "c", "d"];
  const norms = ["must", "mustNot", "may", "needNot"] as const;
  const make = (): AgreementReading => {
    const used = atoms.filter(() => random(2));
    return {
      norm: norms[random(2)],
      action: ["publish", "ship"][random(5) ? 0 : 1],
      conditions: used.map((atom) => when(atom, !!random(2), random(3) ? {} : { anyOf: random(2) })),
      ...(random(6) === 0 && { frequency: "always" as const }),
    };
  };
  let differing = 0;
  for (let i = 0; i < 500; i++) {
    const a = make();
    const b = make();
    const result = compareReadings(a, b);
    assert.equal(compareReadings(b, a).equal, result.equal);
    const names = atoms.filter((atom) => [...a.conditions, ...b.conditions].some((c) => c.atom === atom));
    const every = Array.from({ length: 2 ** names.length }, (_, mask) =>
      Object.fromEntries(names.map((name, j) => [name, !!(mask & (1 << j))])),
    );
    const agree = every.every((values) => says(a, values) === says(b, values));
    assert.equal(result.equal, agree);
    if (!result.equal) {
      differing++;
      assert.ok("scenario" in result);
      const { atoms: values, a: left, b: right } = result.scenario;
      assert.notEqual(says(a, values), says(b, values));
      assert.equal(left.applies, applies(a, values));
      assert.equal(right.applies, applies(b, values));
    }
  }
  assert.ok(differing > 100);
});

test("duplicate references share a unique quote but distinct occurrences stay separate", () => {
  const text = "Publish if approved.";
  const condition = when("approved", true);
  const once = quotedAtoms(reading("must", [condition]), text);
  const twice = quotedAtoms(reading("must", [condition, condition]), text);
  const distinct = reading("must", [
    { ...condition, start: 11, end: 19 },
    { ...condition, start: 24, end: 32 },
  ]);
  for (const [a, b] of [[once, twice], [twice, once]]) {
    assert.deepEqual(compareReadings(a, b), { equal: true });
    assert.equal(compareReadings(a, distinct).equal, false);
  }
});
