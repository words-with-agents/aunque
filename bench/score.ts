import type { Entry } from "../src/catalog.ts";
import { compilePrompt, type CompiledPrompt, type DirectiveNode } from "../src/compiler.ts";
import { guardGroups, guardHolds, type Guard } from "../src/guard-groups.ts";
import { analyzeProgram } from "../src/policy.ts";
import type { ReadingReference } from "../src/reading-eval.ts";
import {
  abstainReasons,
  checkCases,
  isRule,
  type AbstainReason,
  type BenchCase,
  type GoldItem,
  type GoldRule,
  type Shape,
} from "./schema.ts";

export type Reader = (entry: Entry) => Pick<CompiledPrompt, "nodes">;

export interface Rate {
  k: number;
  n: number;
  value: number | null;
  lo: number | null;
  hi: number | null;
}

const z = 1.96;

/** A proportion with its 95% Wilson interval. */
export function rate(k: number, n: number): Rate {
  if (!n) return { k, n, value: null, lo: null, hi: null };
  const p = k / n;
  const scale = 1 + (z * z) / n;
  const center = (p + (z * z) / (2 * n)) / scale;
  const half = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / scale;
  return { k, n, value: p, lo: Math.max(0, center - half), hi: Math.min(1, center + half) };
}

interface Span {
  start: number;
  end: number;
}

function iou(a: Span, b: Span) {
  const inside = Math.min(a.end, b.end) - Math.max(a.start, b.start);
  return inside > 0 ? inside / (a.end - a.start + (b.end - b.start) - inside) : 0;
}

/** Pair gold items with compiled nodes one to one by span overlap, best first. Returns gold index to node index. */
export function align(gold: readonly Span[], nodes: readonly Span[]) {
  const edges: [number, number, number][] = [];
  for (const [i, g] of gold.entries())
    for (const [j, n] of nodes.entries()) {
      const overlap = iou(g, n);
      if (overlap >= 0.5) edges.push([overlap, i, j]);
    }
  edges.sort((a, b) => b[0] - a[0] || a[1] - b[1] || a[2] - b[2]);
  const matches = new Map<number, number>();
  const taken = new Set<number>();
  for (const [, i, j] of edges)
    if (!matches.has(i) && !taken.has(j)) {
      matches.set(i, j);
      taken.add(j);
    }
  return matches;
}

const filler = new Set("the a an is are was were be been it its this that of".split(" "));

function words(text: string) {
  return new Set((text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !filler.has(w)));
}

function normalizeAction(text: string) {
  return text.trim().toLowerCase().replace(/\s+/gu, " ");
}

function similarity(a: string, b: string) {
  const left = words(a);
  const right = words(b);
  const shared = [...left].filter((w) => right.has(w)).length;
  return shared / (left.size + right.size - shared || 1);
}

/** Pair texts that share a content word, best first. Alignment is lenient: identity is scored apart. */
function alignTexts(predicted: readonly string[], gold: readonly string[]) {
  const edges: [number, number, number][] = [];
  for (const [i, p] of predicted.entries())
    for (const [j, g] of gold.entries()) {
      const score = similarity(p, g);
      if (score > 0) edges.push([score, i, j]);
    }
  edges.sort((a, b) => b[0] - a[0] || a[1] - b[1] || a[2] - b[2]);
  const matches = new Map<number, number>();
  const taken = new Set<number>();
  for (const [, i, j] of edges)
    if (!matches.has(i) && !taken.has(j)) {
      matches.set(i, j);
      taken.add(j);
    }
  return matches;
}

export interface Unit {
  id: string;
  /** The cases it reads, in order. */
  cases: string[];
  text: string;
  gold: GoldItem[];
  conflicts: [number, number][];
}

// A group reads its cases as one file, so a conflict can span them.
export function units(cases: readonly BenchCase[]) {
  const byId = new Map(cases.map((c) => [c.id, c]));
  const groups = new Map(
    cases.flatMap((c) => (c.groups ?? []).flatMap((g) => g.cases.map((id) => [id, g] as const))),
  );
  return cases.flatMap((c): Unit[] => {
    const group = groups.get(c.id);
    if (!group) return [{ id: c.id, cases: [c.id], text: c.text, gold: c.gold, conflicts: [] }];
    if (group.cases[0] !== c.id) return [];
    let text = "";
    const gold: GoldItem[] = [];
    const first = new Map<string, number>();
    for (const id of group.cases) {
      const member = byId.get(id)!;
      if (text) text += "\n\n";
      first.set(id, gold.length);
      gold.push(
        ...member.gold.map((g) => ({
          ...g,
          start: g.start + text.length,
          end: g.end + text.length,
        })),
      );
      text += member.text;
    }
    const conflicts = group.conflicts.map(([a, b]): [number, number] => [
      first.get(a.case)! + a.item,
      first.get(b.case)! + b.item,
    ]);
    return [{ id: group.id, cases: group.cases, text, gold, conflicts }];
  });
}

interface Occurrence {
  gold: string;
  predicted: string;
}

const newPairs = () => ({ same: 0, different: 0, kept: 0, missed: 0, falseMerge: 0 });

// Two occurrences are the same proposition when their gold ids match. The checker
// treats them as the same only when the predicted strings are equal.
function pairwise(occurrences: readonly Occurrence[], tally: ReturnType<typeof newPairs>) {
  for (const [i, a] of occurrences.entries())
    for (const b of occurrences.slice(i + 1)) {
      const same = a.gold === b.gold;
      const merged = a.predicted === b.predicted;
      tally[same ? "same" : "different"]++;
      if (same && merged) tally.kept++;
      else if (same) tally.missed++;
      else if (merged) tally.falseMerge++;
    }
}

function sameFunction(a: Guard, b: Guard, atoms: number) {
  if (atoms > 16) throw new RangeError("Guard comparison supports at most 16 distinct atoms.");
  const left = guardGroups(a);
  const right = guardGroups(b);
  for (let scenario = 0; scenario < 2 ** atoms; scenario++)
    if (guardHolds(left, scenario) !== guardHolds(right, scenario)) return false;
  return true;
}

function readRule(gold: GoldRule, node: DirectiveNode) {
  const atoms: Occurrence[] = [];
  const actions: Occurrence[] = [];

  const norm = gold.norm === node.norm;
  const pair = [gold.norm, node.norm];
  const inversion = pair.includes("must") && pair.includes("mustNot");

  const action = normalizeAction(gold.action.text) === normalizeAction(node.action);
  if (action || similarity(gold.action.text, node.action) > 0)
    actions.push({ gold: gold.action.id, predicted: node.action });

  const expected = gold.temporal;
  const actual = node.temporal;
  let order = !expected && !actual;
  if (expected && actual && expected.relation === actual.relation && expected.event === actual.event) {
    order = normalizeAction(expected.action.text) === normalizeAction(actual.action);
    if (order || similarity(expected.action.text, actual.action) > 0)
      actions.push({ gold: expected.action.id, predicted: actual.action });
  }

  const frequency = gold.frequency === node.frequency;

  const aligned = alignTexts(
    node.conditions.map((c) => c.atom),
    gold.conditions.map((c) => c.text),
  );
  const variables = new Map<string, number>();
  const term = (key: string, positive: boolean, anyOf?: number): Guard[number] => {
    if (!variables.has(key)) variables.set(key, variables.size);
    const i = variables.get(key)!;
    return anyOf === undefined ? [i, positive] : [i, positive, anyOf];
  };
  const wanted = gold.conditions.map((c) => term("gold:" + c.id, c.positive, c.anyOf));
  const got = node.conditions.map((c, i) => {
    const target = aligned.get(i);
    return term(
      target === undefined ? "read:" + c.atom : "gold:" + gold.conditions[target].id,
      c.positive,
      c.anyOf,
    );
  });
  const guard = sameFunction(wanted, got, variables.size);
  // "Use tabs in tests" read as one action still carries its scope, so that condition is not lost.
  const plain = (text: string) => normalizeAction(text).replaceAll("`", "");
  const head = plain(gold.action.text) + " ";
  const suffix = plain(node.action).startsWith(head) ? plain(node.action).slice(head.length) : "";
  const found = new Set(aligned.values());
  const dropped = gold.conditions.some((c, i) => !found.has(i) && similarity(suffix, c.text) === 0);
  let flipped = false;
  for (const [i, target] of aligned) {
    const c = node.conditions[i];
    atoms.push({ gold: gold.conditions[target].id, predicted: c.atom });
    flipped ||= c.exception !== gold.conditions[target].exception;
  }

  return {
    norm,
    inversion,
    action,
    order,
    frequency,
    guard,
    dropped,
    flipped,
    exact: norm && action && order && frequency && guard,
    atoms,
    actions,
  };
}

/** Compile each case, or each group of cases, with the real reader. */
function compileUnit(unit: Unit, read: Reader) {
  return read({
    id: unit.id,
    kind: "prompt",
    text: unit.text,
    source: { path: unit.id + ".md", line: 1, column: 1 },
    holes: 0,
  }).nodes;
}

const unresolvedReasons = ["ambiguous", "question", "dynamic", "unsupported"] as const;

export function scoreCases(cases: readonly BenchCase[], read: Reader = compilePrompt) {
  checkCases(cases);
  const t = {
    cases: cases.length,
    rules: 0,
    abstains: Object.fromEntries(abstainReasons.map((r) => [r, { n: 0, correct: 0 }])) as Record<
      AbstainReason,
      { n: number; correct: number }
    >,
    answered: 0,
    matched: 0,
    exact: 0,
    norm: 0,
    action: 0,
    order: 0,
    frequency: 0,
    guard: 0,
    inversions: 0,
    dropped: 0,
    flipped: 0,
    unnecessary: Object.fromEntries(unresolvedReasons.map((r) => [r, 0])) as Record<
      (typeof unresolvedReasons)[number],
      number
    >,
    atoms: newPairs(),
    actionPairs: newPairs(),
    conflicts: { tp: 0, fp: 0, fn: 0 },
    bySource: { real: { tp: 0, fp: 0, fn: 0 }, authored: { tp: 0, fp: 0, fn: 0 } },
    shapes: {
      all: {} as Partial<Record<Shape, number>>,
      real: {} as Partial<Record<Shape, number>>,
      authored: {} as Partial<Record<Shape, number>>,
    },
  };

  // Real means copied from a public file. A group is real only when all of its cases are.
  const real = new Map(cases.map((c) => [c.id, "repo" in c.source]));
  for (const c of cases)
    for (const g of c.gold)
      if (isRule(g) && g.shape)
        for (const key of ["all", real.get(c.id) ? "real" : "authored"] as const)
          t.shapes[key][g.shape] = (t.shapes[key][g.shape] ?? 0) + 1;

  for (const unit of units(cases)) {
    const nodes = compileUnit(unit, read);
    const pairs = align(unit.gold, nodes);
    const atoms: Occurrence[] = [];
    const actions: Occurrence[] = [];

    for (const [i, gold] of unit.gold.entries()) {
      const node = pairs.get(i) === undefined ? undefined : nodes[pairs.get(i)!];
      if (!isRule(gold)) {
        t.abstains[gold.abstain].n++;
        if (node?.kind !== "directive") t.abstains[gold.abstain].correct++;
        continue;
      }
      t.rules++;
      if (node?.kind === "unresolved") t.unnecessary[node.reason]++;
      if (node?.kind !== "directive") continue;
      const result = readRule(gold, node);
      t.matched++;
      for (const key of ["norm", "action", "order", "frequency", "guard", "exact"] as const)
        if (result[key]) t[key]++;
      if (result.inversion) t.inversions++;
      if (result.dropped) t.dropped++;
      if (result.flipped) t.flipped++;
      atoms.push(...result.atoms);
      actions.push(...result.actions);
    }
    t.answered += nodes.filter((n) => n.kind === "directive").length;
    pairwise(atoms, t.atoms);
    pairwise(actions, t.actionPairs);

    const where = new Map(nodes.map((n, i) => [`${n.source.line}:${n.source.column}`, i]));
    const byNode = new Map([...pairs].map(([g, n]) => [n, g]));
    const key = (a: number | string, b: number | string) => [a, b].sort().join("|");
    const found = new Set(
      analyzeProgram(nodes)
        .diagnostics.filter((d) => d.code === "logic.conflict" && d.related)
        .map((d) => {
          const [a, b] = [d.source, d.related!].map((l) => where.get(`${l.line}:${l.column}`)!);
          return key(byNode.get(a) ?? "node" + a, byNode.get(b) ?? "node" + b);
        }),
    );
    const expected = new Set(unit.conflicts.map(([a, b]) => key(a, b)));
    const source = unit.cases.every((id) => real.get(id)) ? "real" : "authored";
    const missed = [...expected].filter((pair) => !found.has(pair)).length;
    for (const tally of [t.conflicts, t.bySource[source]]) {
      for (const pair of found) tally[expected.has(pair) ? "tp" : "fp"]++;
      tally.fn += missed;
    }
  }

  const identity = ({
    same,
    different,
    kept,
    missed,
    falseMerge,
  }: ReturnType<typeof newPairs>) => ({
    precision: rate(kept, kept + falseMerge),
    recall: rate(kept, same),
    f1: kept + falseMerge + missed ? (2 * kept) / (2 * kept + falseMerge + missed) : null,
    falseMerges: rate(falseMerge, different),
    missedMerges: rate(missed, same),
  });
  const nonRules = abstainReasons.map((r) => t.abstains[r]);
  const unnecessary = unresolvedReasons.reduce((sum, r) => sum + t.unnecessary[r], 0);

  return {
    cases: t.cases,
    gold: { rules: t.rules, abstentions: nonRules.reduce((sum, r) => sum + r.n, 0) },
    detection: {
      precision: rate(t.matched, t.answered),
      recall: rate(t.matched, t.rules),
    },
    structure: {
      norm: rate(t.norm, t.matched),
      action: rate(t.action, t.matched),
      order: rate(t.order, t.matched),
      frequency: rate(t.frequency, t.matched),
      guard: rate(t.guard, t.matched),
      exact: rate(t.exact, t.matched),
      inversions: rate(t.inversions, t.matched),
      droppedConditions: rate(t.dropped, t.matched),
      flippedExceptions: rate(t.flipped, t.matched),
    },
    identity: { atoms: identity(t.atoms), actions: identity(t.actionPairs) },
    abstention: {
      coverage: rate(t.matched, t.rules),
      selectivePrecision: rate(t.exact, t.answered),
      correct: rate(
        nonRules.reduce((sum, r) => sum + r.correct, 0),
        nonRules.reduce((sum, r) => sum + r.n, 0),
      ),
      correctByReason: Object.fromEntries(
        abstainReasons.map((r) => [r, rate(t.abstains[r].correct, t.abstains[r].n)]),
      ) as Record<AbstainReason, Rate>,
      unnecessary: { ...rate(unnecessary, t.rules), byReason: t.unnecessary },
    },
    conflicts: {
      ...t.conflicts,
      precision: rate(t.conflicts.tp, t.conflicts.tp + t.conflicts.fp),
      recall: rate(t.conflicts.tp, t.conflicts.tp + t.conflicts.fn),
      bySource: t.bySource,
    },
    shapes: t.shapes,
  };
}

export type Report = ReturnType<typeof scoreCases>;

/** Convert gold rules to references for `evaluateReadings`, one per compiled node. */
export function toReadingReference(c: BenchCase, compiled: Pick<CompiledPrompt, "nodes">) {
  const pairs = align(c.gold, compiled.nodes);
  const rules = new Map<number, GoldRule>();
  for (const [i, j] of pairs) {
    const gold = c.gold[i];
    if (isRule(gold)) rules.set(j, gold);
  }
  return compiled.nodes.map((_, index): ReadingReference => {
    const rule = rules.get(index);
    return {
      index,
      expected: rule
        ? {
            action: rule.action.text,
            norm: rule.norm,
            conditions: rule.conditions.map(({ text, positive, exception, anyOf }) => ({
              atom: text,
              positive,
              exception,
              ...(anyOf !== undefined && { anyOf }),
            })),
          }
        : null,
    };
  });
}
