import type { Entry, Location } from "./catalog.ts";
import { compilePrompt, type DirectiveNode, type PromptNode } from "./compiler.ts";
import { analyzeProgram } from "./policy.ts";
import { score, type Example } from "./score.ts";

interface Authority {
  authority: string;
  rank: number;
}
export interface MeaningOptions extends Authority {
  scope: string;
  facts?: readonly string[];
  exceptions?: readonly (Authority & { action: string; when: string })[];
}

interface Citation {
  source: Location;
  start: number;
  end: number;
  quote: string;
}

type Reading =
  | { kind: "fact"; claim: string }
  | ({ kind: "instruction"; exceptionTo?: string } & Pick<
      DirectiveNode,
      "norm" | "action" | "conditions"
    >);

export type MeaningUnit = Reading & Authority & { key: string; scope: string; cites: Citation[] };
export type PromptMeaning = ReturnType<typeof readPromptMeaning>;

function plain(node: PromptNode): node is DirectiveNode {
  return node.kind === "directive" && !node.temporal && !node.frequency && !!node.independent;
}

// Reparse both clauses. A repeated action must match the prohibition literally.
function expand(entry: Entry, quote: string) {
  const match =
    /^Do not ([a-z ]+) by default, but you (may|must) if ([a-z ]+)\.$/.exec(quote) ??
    /^Do not ([a-z ]+), but you (may|must) \1 if ([a-z ]+)\.$/.exec(quote);
  if (!match) return;
  const [, action, norm, when] = match;
  const text = `Do not ${action}.\nIf ${when}, you ${norm} ${action}.`;
  const { nodes } = compilePrompt({ ...entry, text });
  if (nodes.length !== 2) return;
  const [base, rule] = nodes;
  if (
    !plain(base) ||
    !plain(rule) ||
    base.norm !== "mustNot" ||
    base.action !== action ||
    base.conditions.length ||
    rule.action !== action ||
    rule.norm !== norm ||
    rule.conditions.length !== 1
  )
    return;
  const [guard] = rule.conditions;
  if (guard.positive && !guard.exception && guard.atom === when) return [base, rule];
}

/** One self-contained sentence per nonblank line. Never infer precedence from order. */
export function readPromptMeaning(entry: Entry, options: MeaningOptions) {
  const { scope, exceptions = [] } = options;
  if (
    !scope.trim() ||
    [options, ...exceptions].some(
      (a) => !a.authority.trim() || !Number.isSafeInteger(a.rank) || a.rank < 0,
    )
  )
    throw new TypeError("Declare scope, authority and nonnegative ranks.");
  const byGuard = new Map(exceptions.map((e) => [JSON.stringify([e.action, e.when]), e]));
  if (
    byGuard.size !== exceptions.length ||
    exceptions.some((e) => !e.action.trim() || !e.when.trim() || e.rank < options.rank)
  )
    throw new TypeError("Declare one exception per action and guard with sufficient rank.");
  const compiled = compilePrompt(entry, options);
  const nodes = new Map(compiled.nodes.map((node) => [node.start, node]));
  const units = new Map<string, MeaningUnit>();
  const unknown: (Citation & { reason: string })[] = [];
  const rules = new Map<string, DirectiveNode>();
  const bans = new Map<string, string>();
  function add(reading: Reading, { authority, rank }: Authority, cite: Citation, literal?: string) {
    const key = JSON.stringify([scope, authority, rank, reading, literal]);
    const prior = units.get(key);
    if (prior) prior.cites.push(cite);
    else units.set(key, { ...reading, scope, authority, rank, key, cites: [cite] });
    return key;
  }
  let offset = 0,
    total = 0;
  for (const [i, raw] of entry.text.split("\n").entries()) {
    const start = offset;
    offset += raw.length + 1;
    const quote = raw.replace(/\r$/, "");
    if (!quote.trim()) continue;
    total++;
    const source = {
      path: entry.source.path,
      line: entry.source.line + i,
      column: i ? 1 : entry.source.column,
    };
    const cite = { start, end: start + quote.length, quote, source };
    const node = nodes.get(start);
    if (node?.end !== cite.end || !node.independent || entry.branches?.length) {
      unknown.push({ ...cite, reason: "context" });
    } else if (node.kind === "fact") {
      add({ kind: "fact", claim: quote }, options, cite);
    } else {
      const parsed = plain(node)
        ? [node]
        : node.kind === "unresolved"
          ? expand(entry, quote)
          : undefined;
      if (!parsed) {
        unknown.push({ ...cite, reason: node.kind === "unresolved" ? node.reason : "unsupported" });
        continue;
      }
      for (const rule of parsed) {
        const { action, norm, conditions } = rule;
        const [guard] = conditions;
        // The compiler folds whitespace, emphasis and polite suffixes. Only the exact
        // standalone forms of an expanded pair can safely share its keys.
        const ban =
          norm === "mustNot" &&
          !conditions.length &&
          (parsed.length === 2 ||
            quote === `You must not ${action}.` ||
            quote === `Do not ${action}.`);
        const conditional =
          conditions.length === 1 &&
          guard.positive &&
          !guard.exception &&
          (norm === "may" || norm === "must") &&
          (parsed.length === 2 || quote === `If ${guard.atom}, you ${norm} ${action}.`);
        const authority = conditional
          ? byGuard.get(JSON.stringify([action, guard.atom]))
          : undefined;
        const key = add(
          { kind: "instruction", action, norm, conditions },
          authority ?? options,
          cite,
          ban || conditional ? undefined : quote,
        );
        if (ban) bans.set(action, key);
        rules.set(key, { ...rule, source, rank: authority?.rank ?? options.rank });
      }
    }
  }
  for (const unit of units.values())
    if (unit.kind === "instruction" && unit.rank > options.rank && bans.has(unit.action))
      unit.exceptionTo = bans.get(unit.action);
  const { diagnostics } = analyzeProgram([...rules.values()]);
  return {
    text: entry.text,
    units: [...units.values()],
    unknown,
    diagnostics,
    coverage: { modeled: total - unknown.length, total, holes: compiled.coverage.holes },
  };
}

export interface MeaningCheck {
  tokenizer: string;
  countTokens: (text: string) => number;
  caseIds: readonly string[];
  examples: readonly Example[];
}

export function comparePromptMeaning(
  left: PromptMeaning,
  right: PromptMeaning,
  check: MeaningCheck,
) {
  const { tokenizer, countTokens, examples, caseIds } = check;
  if (!tokenizer.trim()) throw new TypeError("Name the tokenizer.");
  function measure({ text, units, coverage }: PromptMeaning) {
    const tokens = countTokens(text);
    if (!Number.isSafeInteger(tokens) || tokens < 0 || (tokens === 0 && text))
      throw new RangeError("Invalid token count.");
    const facts = units.filter((u) => u.kind === "fact").length;
    return {
      tokens,
      characters: Array.from(text).length,
      facts,
      instructions: units.length - facts,
      coverage,
    };
  }
  const before = measure(left),
    after = measure(right);
  const keys = new Set(right.units.map((u) => u.key));
  const annotations = left.units.map(({ key, kind }) => ({ id: key, kind, kept: keys.has(key) }));
  const expected = new Set(caseIds);
  if (expected.size !== caseIds.length || caseIds.some((id) => !id.trim()))
    throw new TypeError("Declare distinct case ids.");
  const complete =
    [left, right].every(
      (m) => m.units.length && !m.unknown.length && !m.coverage.holes && !m.diagnostics.length,
    ) &&
    expected.size === examples.length &&
    examples.every((e) => expected.has(e.id) && e.expected.some((value) => value.trim())) &&
    examples.some((e) => !e.expected.includes("outside"));
  const sameUnits = keys.size === annotations.length && annotations.every((a) => a.kept);
  function order(model: PromptMeaning) {
    return model.units
      .flatMap((unit) => {
        const defaultBan = unit.kind === "instruction" && unit.norm === "mustNot";
        return unit.cites.map(({ start }) => ({ key: unit.key, start, defaultBan }));
      })
      .sort((a, b) => a.start - b.start || Number(b.defaultBan) - Number(a.defaultBan))
      .map((item) => item.key);
  }
  const sameOrder = sameUnits && JSON.stringify(order(left)) === JSON.stringify(order(right));
  const result = complete ? score(after.tokens, annotations, examples) : null;
  const density =
    sameOrder && result?.per100
      ? {
          per100Tokens: result.per100,
          per100Characters: {
            facts: (100 * after.facts) / after.characters,
            instructions: (100 * after.instructions) / after.characters,
          },
        }
      : null;
  return {
    tokenizer,
    before,
    after,
    saved: before.tokens - after.tokens,
    charactersSaved: before.characters - after.characters,
    sameUnits,
    sameOrder,
    fidelity: result?.fidelity ?? null,
    density,
  };
}
