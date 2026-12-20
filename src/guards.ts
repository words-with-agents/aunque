import type { Entry } from "./catalog.ts";
import {
  headerCondition,
  isActionVerb,
  parseAssistedAction,
  parsePrerequisite,
  unsupportedScope,
  type Clause,
  type ClauseCondition,
} from "./clauses.ts";
import { objectPronoun, referenceCue } from "./context.ts";
import { qualifier } from "./passages.ts";

export type Term = ClauseCondition & { start: number; end: number };
type Reading = Pick<Clause, "action" | "norm"> & { conditions: Term[] };

/** Read one English instruction. Term offsets are UTF-16 slices of this sentence. */
export function readGuard(entry: Entry, text: string): Reading | undefined {
  if (entry.holes || entry.branches?.length) return;
  const sentence = text.replace(/[.!;]$/, "");
  if (/[.!?;\r\n\uFFFC]/.test(sentence)) return;
  const marker = /(?:^|[ \t]+)((?:only[ \t]+)?(?:if|when)|unless)[ \t]+/i.exec(sentence);
  if (!marker) return;
  const start = marker.index + marker[0].length;
  const tail = sentence.slice(start);
  const boundary = marker.index ? null : /[,:][ \t]+/.exec(tail);
  if (!marker.index && !boundary) return;
  const end = boundary?.index ?? tail.length;
  if (end < 1) return;
  const command = boundary
    ? tail.slice(end + boundary[0].length).replace(/^then[ \t]+/i, "")
    : sentence.slice(0, marker.index).replace(/,$/, "");
  if (unsupportedScope.test(command) || referenceCue(command, true)) return;
  const prerequisite = /^only\b/i.test(marker[1]);
  const kind = prerequisite ? "only" : /^unless$/i.test(marker[1]) ? "unless" : "if";
  const conditions = readTerms(tail.slice(0, end), start, kind);
  if (!conditions) return;
  // Check imperative force on the canonical prerequisite before adding alternatives.
  const parsed = prerequisite
    ? parsePrerequisite(command + " only if " + conditions[0].atom)
    : parseAssistedAction(command, false);
  if (
    !parsed ||
    (!prerequisite && parsed.conditions.length) ||
    ("frequency" in parsed && parsed.frequency)
  )
    return;
  const { action, norm } = parsed;
  if (!prerequisite && marker.index && /^(?:ask|check|confirm|verify)$/.test(action)) return;
  if (
    !/^[a-z]+(?: (?:\S+|(?:an?|the|your|our|both|all|several) .+))?$/i.test(action) ||
    qualifier.test(action) ||
    /\bthen\b/i.test(action)
  )
    return;
  return { action, norm, conditions };
}

// Keep a completed check as one proposition. Its actor and object distinguish
// approval of this draft from approval by someone else or of another document.
function completedCheck(part: string) {
  const actor =
    /^the (?:editor|reviewer|owner|user|author|maintainer|manager|admin|agent|team)(s?) (has|have)(?:n['’]t| not)? /i.exec(
      part,
    );
  if (!actor || Boolean(actor[1]) !== /^have$/i.test(actor[2])) return false;
  const check =
    /^(?:explicitly )?(?:approved|signed|reviewed|accepted|verified|validated|confirmed|rejected) the (?:(?:final|updated|current|original) )?([a-z]+)$/i.exec(
      part.slice(actor[0].length),
    );
  return !!check && !!objectPronoun(check[1]);
}

export function readTerms(
  text: string,
  start: number,
  kind: "if" | "only" | "unless",
  group = 0,
  allowedStates?: ReadonlySet<string>,
) {
  const exception = kind === "unless";
  const invert = kind !== "if";
  const parts = text.split(/([ \t]+(?:and|or)[ \t]+)/i);
  const connector = parts[1]?.trim().toLowerCase();
  if (connector && /^not[ \t]+/i.test(parts[0])) return;
  // Negating "A and B" requires either missing term. Negating "A or B" requires both.
  const alternative = connector === (invert ? "and" : "or");
  const conditions: Term[] = [];
  let offset = start;
  let explicit: boolean | undefined;
  for (const [i, original] of parts.entries()) {
    if (i % 2) {
      if (original.trim().toLowerCase() !== connector) return;
      offset += original.length;
      continue;
    }
    const part = original.replace(/[ \t]+/g, " ");
    const state = /^((?:the )?[a-z][\w-]* (?:is|are)(?:n['’]t)? )?(?:not )?([a-z][\w-]*)$/i.exec(
      part,
    );
    const predicate =
      completedCheck(part) ||
      /^(?:the )?[a-z][\w-]* (?:pass(?:es)?|fails?|succeeds?|exists?)$/i.test(part);
    if (
      (!state && !predicate) ||
      (state && (allowedStates ? !allowedStates.has(state[2].toLowerCase()) : isActionVerb(state[2]))) ||
      referenceCue(part, true)
    )
      return;
    if (
      /\b(?:they|he|she|this|that|these|those|then|also|either|neither|none|nothing|nobody|nowhere)\b/i.test(
        part,
      )
    )
      return;
    // A missing second subject could refer back to the first one.
    const subject = predicate || !!state?.[1];
    if (explicit !== undefined && explicit !== subject) return;
    explicit = subject;
    const condition = headerCondition("if " + part);
    if (!condition || qualifier.test(condition.atom)) return;
    conditions.push({
      atom: condition.atom,
      ...(condition.key && { key: condition.key }),
      positive: condition.positive !== invert,
      exception,
      start: offset,
      end: offset + original.length,
      ...(alternative && { anyOf: group }),
    });
    offset += original.length;
  }
  return conditions;
}

export const optionalRequirement =
  /\b(?:approvals?|sign[ -]?offs?|permissions?|rules?|requirements?|prerequisites?|conditions?)(?:[ \t]+(?:above|below))?[ \t]+(?:(?:is|are)[ \t]+(?:optional|waived|not[ \t]+required)|(?:may|can)[ \t]+be[ \t]+waived)\b/i;

// Markdown markers and comments can obscure a following exception.
export function hasTrailingException(text: string, scoped: boolean | "peer" = false) {
  const tail = text.replace(/<!--[\s\S]*?-->|[*_]/g, "");
  const exception =
    /^[^a-z]*(?:unless|except(?:ions?)?|(?:this\s+rule|it)\s+does(?:\s+not|n['’]t)\s+apply)\b/i;
  if (exception.test(tail)) return true;
  if (!scoped) return false;
  const explicitException =
    /^(?:(?:if|when|for)[ \t]+[^,.!?;:\r\n]+[,:][ \t]+(?:then[ \t]+)?)?(?:(?:this|the(?:[ \t]+(?:previous|preceding|above))?)[ \t]+(?:rule|restriction)|it)[ \t]+does(?:[ \t]+not|n['’]t)[ \t]+apply\b/i;
  const inAdjacentText = (text: string, peer = false) => {
    const adjacent = text.replace(
      /^(?:\[x\]|(?:however|nevertheless),[ \t]+|(?!(?:except|unless|if\b|when\b|for\b))[a-z]+(?:[ \t]+[a-z]+){0,2}:|[^a-z])+/i,
      "",
    );
    const first = adjacent.split(/[.!?;\r\n]/, 1)[0];
    if (
      optionalRequirement.test(first) &&
      (!peer || /\b(?:above|previous|preceding|this)\b/i.test(first))
    ) return true;
    return exception.test(adjacent) || explicitException.test(adjacent);
  };
  if (inAdjacentText(tail, scoped === "peer")) return true;
  const heading = /^[ \t]*\r?\n(?:[ \t]*\r?\n)*[ ]{0,3}#{1,6}[ \t]+(?:(?:if|when|for)[ \t]+[^\r\n]+|waivers?(?:[ \t]+#+)?[ \t]*)\r?\n/i.exec(tail);
  return !!heading && inAdjacentText(tail.slice(heading[0].length));
}
