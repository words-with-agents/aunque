import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { norms, type Norm } from "../src/logic.ts";

export const abstainReasons = [
  "ambiguous",
  "question",
  "dynamic",
  "unsupported",
  "fact",
  "example",
] as const;
export type AbstainReason = (typeof abstainReasons)[number];

export const hardTags = [
  "nested-exception",
  "any-of",
  "pronoun",
  "inherited-scope",
  "order",
  "numeric-cap",
] as const;
export type HardTag = (typeof hardTags)[number];

/** What a checker must remember to judge a rule. See ANNOTATING.md for how to choose. Reported, never scored. */
export const shapes = ["static", "order", "count", "state"] as const;
export type Shape = (typeof shapes)[number];

/** An identity label: two atoms or actions with the same id in a case or group are the same proposition. */
export interface Labeled {
  text: string;
  id: string;
}

export interface GoldCondition extends Labeled {
  positive: boolean;
  exception: boolean;
  /** Conditions with the same number are alternatives. */
  anyOf?: number;
}

export interface GoldTemporal {
  relation: "before" | "after" | "until";
  action: Labeled;
  event: boolean;
}

interface GoldSpan {
  /** UTF-16 offsets into the case text, end exclusive. */
  start: number;
  end: number;
  tags?: HardTag[];
}

export interface GoldRule extends GoldSpan {
  norm: Norm;
  /** Required on the dev split. The locked test split may leave it out. */
  shape?: Shape;
  action: Labeled;
  conditions: GoldCondition[];
  temporal?: GoldTemporal;
  frequency?: "always";
}

export interface GoldAbstain extends GoldSpan {
  abstain: AbstainReason;
}

export type GoldItem = GoldRule | GoldAbstain;

export function isRule(item: GoldItem): item is GoldRule {
  return "norm" in item;
}

export interface GoldRef {
  case: string;
  item: number;
}

/** Cases read as one file. Declare the group on its first case. */
export interface ConflictGold {
  id: string;
  cases: string[];
  conflicts: [GoldRef, GoldRef][];
}

export type BenchSource =
  | { repo: string; path: string; commit: string; license: string; url: string }
  | { origin: "authored" };

export const splits = ["dev", "test"] as const;
export type Split = (typeof splits)[number];

export interface BenchCase {
  id: string;
  split: Split;
  source: BenchSource;
  /** Where the text was found: agents, skill, mcp or negative. Not scored. */
  kind?: string;
  /** Hints from the mining step. Not scored: `gold` carries the scored tags. */
  tags?: string[];
  text: string;
  gold: GoldItem[];
  groups?: ConflictGold[];
}

function fail(id: string, message: string): never {
  throw new TypeError(`${id}: ${message}`);
}

function checkLabeled(id: string, what: string, { text, id: label }: Labeled) {
  if (!text?.trim() || !label?.trim()) fail(id, `${what} needs text and an id.`);
}

function checkItem(id: string, split: Split, text: string, item: GoldItem, n: number) {
  const what = `gold item ${n}`;
  if (
    !Number.isInteger(item.start) ||
    !Number.isInteger(item.end) ||
    item.start < 0 ||
    item.end <= item.start ||
    item.end > text.length
  )
    fail(id, `${what} needs a range inside the text.`);
  if (item.tags?.some((tag) => !hardTags.includes(tag))) fail(id, `${what} has an unknown tag.`);
  if (!isRule(item)) {
    if (!abstainReasons.includes(item.abstain)) fail(id, `${what} has an unknown abstain reason.`);
    return;
  }
  if (!norms.includes(item.norm)) fail(id, `${what} has an unknown norm.`);
  if (item.shape === undefined ? split === "dev" : !shapes.includes(item.shape))
    fail(id, `${what} needs a shape of ${shapes.join(", ")}.`);
  checkLabeled(id, `${what} action`, item.action);
  for (const c of item.conditions) {
    checkLabeled(id, `${what} condition`, c);
    if (typeof c.positive !== "boolean" || typeof c.exception !== "boolean")
      fail(id, `${what} condition needs positive and exception.`);
  }
  if (item.temporal) {
    if (!["before", "after", "until"].includes(item.temporal.relation))
      fail(id, `${what} has an unknown time relation.`);
    checkLabeled(id, `${what} time action`, item.temporal.action);
  }
}

/** Reject annotations that would silently skew the scores. */
export function checkCases(cases: readonly BenchCase[]) {
  const byId = new Map<string, BenchCase>();
  for (const c of cases) {
    if (!c.id?.trim() || byId.has(c.id)) fail(String(c.id), "needs a unique id.");
    byId.set(c.id, c);
    if (!splits.includes(c.split)) fail(c.id, "needs a split of dev or test.");
    const s = c.source as Record<string, unknown> | undefined;
    const sourced =
      s && "origin" in s
        ? s.origin === "authored"
        : ["repo", "path", "commit", "license", "url"].every(
            (k) => typeof s?.[k] === "string" && (s[k] as string).trim(),
          );
    if (!sourced) fail(c.id, "needs a source with its SPDX license, or origin authored.");
    if (typeof c.text !== "string" || !c.text.trim()) fail(c.id, "needs text.");
    c.gold.forEach((item, n) => checkItem(c.id, c.split, c.text, item, n));
    const sorted = c.gold.toSorted((a, b) => a.start - b.start);
    if (sorted.some((item, n) => n && item.start < sorted[n - 1].end))
      fail(c.id, "has overlapping gold items.");
  }
  const members = new Map<string, string>();
  for (const c of cases) {
    for (const group of c.groups ?? []) {
      if (group.cases[0] !== c.id) fail(c.id, `declare group ${group.id} on its first case.`);
      for (const id of group.cases) {
        const member = byId.get(id);
        if (!member || members.has(id) || member.split !== c.split)
          fail(c.id, `group ${group.id} needs known cases of one split, each in one group.`);
        members.set(id, group.id);
      }
      for (const ref of group.conflicts.flat()) {
        const item = group.cases.includes(ref.case) && byId.get(ref.case)?.gold[ref.item];
        if (!item || !isRule(item))
          fail(c.id, `group ${group.id} conflicts name a rule in the group.`);
      }
    }
  }
}

export function loadCases(dir: string, split?: Split) {
  const cases = readdirSync(dir, { recursive: true, encoding: "utf8" })
    .filter((name) => name.endsWith(".jsonl"))
    .sort()
    .flatMap((name) =>
      readFileSync(join(dir, name), "utf8")
        .split("\n")
        .filter((line) => line.trim())
        .map((line, n) => {
          try {
            return JSON.parse(line) as BenchCase;
          } catch {
            throw new SyntaxError(`${name}:${n + 1} is not valid JSON.`);
          }
        }),
    );
  checkCases(cases);
  return split ? cases.filter((c) => c.split === split) : cases;
}
