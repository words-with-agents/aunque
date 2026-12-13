import { isDeepStrictEqual } from "node:util";
import type { DirectiveRequest } from "./assist.ts";
import type { Entry } from "./catalog.ts";
import type { Policy } from "./logic.ts";
import {
  readPromptMeaning,
  comparePromptMeaning,
  type MeaningOptions,
  type MeaningCheck,
  type PromptMeaning,
} from "./meaning.ts";
import { diffPolicies } from "./score.ts";

export type MergeOptions = MeaningOptions & Pick<MeaningCheck, "tokenizer" | "countTokens">;

function selection(entry: Entry, options: MeaningOptions) {
  const before = readPromptMeaning(entry, options);
  if (before.unknown.length || before.coverage.holes || before.diagnostics.length) return;
  const rules = before.units.filter((u) => u.kind === "instruction");
  const ban = rules.find((r) => r.norm === "mustNot");
  const exception = rules.find((r) => r.norm === "may");
  if (
    rules.length !== 2 ||
    !ban ||
    !exception ||
    exception.exceptionTo !== ban.key ||
    ban.cites.length !== 1 ||
    exception.cites.length !== 1
  )
    return;
  const [a, b] = rules.map((rule) => rule.cites[0]);
  const action = ban.action,
    when = exception.conditions[0].atom;
  // The reader links only exact standalone forms to their default ban.
  if (
    !/^[a-z]+(?: [a-z]+)*$/.test(action) ||
    !/^[a-z]+(?: [a-z]+)*$/.test(when) ||
    !/^\r?\n$/.test(entry.text.slice(a.end, b.start))
  )
    return;
  return { before, action, when, start: a.start, end: b.end, originals: [a.quote, b.quote] };
}

function policy(model: PromptMeaning, action: string): Policy {
  const scenarios = [false, true].flatMap((inScope) =>
    [false, true].map((value) => ({
      id: (inScope ? "inside." : "outside.") + value,
      inScope,
      value,
    })),
  );
  const rules = model.units
    .filter((u) => u.kind === "instruction")
    .map((rule, i) => ({
      id: String(i),
      source: rule.cites[0].source,
      norm: rule.norm,
      rank: rule.rank,
      cases: scenarios
        .filter((s) => s.inScope && rule.conditions.every((c) => c.positive === s.value))
        .map((s) => s.id),
    }));
  return { action, scenarios, rules };
}

function verify(
  entry: Entry,
  options: MergeOptions,
  pair: NonNullable<ReturnType<typeof selection>>,
  replacement?: string,
) {
  const { before, action, when, start, end, originals } = pair;
  const proposed = replacement ?? `Do not ${action} by default, but you may if ${when}.`;
  if (!/^[A-Z][a-z]*(?:[,;.]? [A-Za-z]+)*\.$/.test(proposed)) return null;
  const text = entry.text.slice(0, start) + proposed + entry.text.slice(end);
  const after = readPromptMeaning({ ...entry, text }, options);
  const rules = after.units.filter((u) => u.kind === "instruction");
  const unless =
    proposed === `Do not ${action} unless ${when}.` ||
    proposed === `You must not ${action} unless ${when}.`;
  if (
    after.unknown.length ||
    after.coverage.holes ||
    after.diagnostics.length ||
    !rules.length ||
    !proposed.includes(action) ||
    rules.some(
      (r) =>
        r.action !== action ||
        r.conditions.length > 1 ||
        r.conditions.some(
          (c) =>
            c.atom !== when ||
            !proposed.includes(when) ||
            (unless
              ? r.norm !== "mustNot" || c.positive || !c.exception
              : !c.positive || c.exception),
        ),
    )
  )
    return null;
  const reference = policy(before, action);
  const candidate = policy(after, action);
  const decisions = diffPolicies(reference, candidate);
  const check = comparePromptMeaning(before, after, {
    ...options,
    caseIds: reference.scenarios.map((s) => s.id),
    examples: decisions.examples,
  });
  const recommend = check.density !== null && check.saved > 0;
  return { originals, proposed, text, when, reference, candidate, decisions, check, recommend };
}

export function checkPromptMerge(entry: Entry, options: MergeOptions, replacement?: string) {
  const pair = selection(entry, options);
  return pair ? verify(entry, options, pair, replacement) : null;
}

type Proposal = NonNullable<ReturnType<typeof checkPromptMerge>>;
const pending = new WeakMap<
  Proposal,
  { entry: Entry; options: MergeOptions; result: Proposal; approving?: boolean }
>();

export async function proposePromptMerge(
  entry: Entry,
  { countTokens, ...settings }: MergeOptions,
  { start, text, consent, provide }: DirectiveRequest,
) {
  const snapshot = structuredClone({ entry, settings });
  const options = { ...snapshot.settings, countTokens };
  const pair = selection(snapshot.entry, options);
  if (
    consent !== true ||
    !pair ||
    pair.start !== start ||
    text.length > 4096 ||
    text !== snapshot.entry.text.slice(start, pair.end)
  )
    throw new TypeError("Select and authorize the exact pair.");
  let answer;
  try {
    answer = await provide(text);
  } catch {
    // The provider exception may contain private text.
    throw new TypeError("Invalid merge proposal.");
  }
  const result =
    typeof answer === "string" &&
    answer.length <= 4096 &&
    verify(snapshot.entry, options, pair, answer);
  if (!result) throw new TypeError("Invalid merge proposal.");
  if (result.recommend)
    pending.set(result, { entry: snapshot.entry, options, result: structuredClone(result) });
  return result;
}

export function approvePromptMerge(
  proposal: Proposal,
  entry: Entry,
  options: MergeOptions,
  decision: { approved: true },
) {
  const state = pending.get(proposal);
  const invalid = () =>
    new TypeError("Approval requires the original recommendation and unchanged input.");
  if (!state || state.approving) throw invalid();
  const unchanged = () =>
    decision?.approved === true &&
    isDeepStrictEqual(state.entry, entry) &&
    isDeepStrictEqual(state.options, options) &&
    isDeepStrictEqual(state.result, proposal);
  state.approving = true;
  try {
    const { countTokens } = state.options;
    if (
      !unchanged() ||
      countTokens(state.entry.text) !== state.result.check.before.tokens ||
      countTokens(state.result.text) !== state.result.check.after.tokens ||
      !unchanged()
    )
      throw invalid();
  } finally {
    state.approving = false;
  }
  pending.delete(proposal);
  return state.result;
}
