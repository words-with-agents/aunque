import { proseSentences, restriction } from "./clauses.ts";
import type { Entry } from "./catalog.ts";
import { canonicalProposalAction, type compileExceptions } from "./compiler.ts";
import {
  citedPassages,
  referenceCue,
  scopeContext,
  type Passage,
  type ScopeCitation,
} from "./context.ts";
import { hasTrailingException, optionalRequirement, readTerms } from "./guards.ts";
import { englishObject, modal, modalCue, politePrefix } from "./modal.ts";
import { qualifier } from "./passages.ts";
import { englishScope } from "./protocol.ts";
import type { ScopeReading } from "./scope-reading.ts";

export interface PrerequisiteReading {
  index: number;
  kind: "instruction" | "description" | "exception" | "uncertain";
  related?: number;
}

export const prerequisite = /(?<![\w-])only\s+(?:if|when)(?![\w-])/i;
const emphasizedKeyword =
  /(?<![\w*_\\])(\*{1,3}|_{1,3})(only(?:\s+(?:if|when))?|if|when)\1(?![\w*_])/gi;

function classify(text: string): PrerequisiteReading["kind"] {
  const parts = text.replace(/[.!;]$/, "").split(prerequisite);
  if (parts.length !== 2) return "uncertain";
  const [before, after] = parts.map((part) => part.trim());
  const [condition, action, extra] = before ? [after, before] : after.split(/[:,] /);
  if (
    !action ||
    extra !== undefined ||
    !/^[a-z0-9 -]+$/i.test(condition) ||
    qualifier.test(condition)
  )
    return "uncertain";
  const command = action.replace(/,$/, "").replace(politePrefix, "");
  const cue = modalCue(command);
  const force = modal.find(([, pattern]) => pattern.test(cue));
  if (force && force[0] !== "must") return "uncertain";
  const verb = force ? cue.replace(force[1], "") : command;
  if (
    qualifier.test(verb) ||
    /\b(?:allowed|permitted|required|expected|authorized|has|have) to\b|[\uFFFC&|]/i.test(verb)
  )
    return "uncertain";
  const object = /^\S+ (.+)$/.exec(verb)?.[1];
  const determined = !!object && englishObject.test(object);
  const explicit = !!force || (determined && /^escalate /i.test(verb));
  // An action word can modify a subject, as in “Build logs appear”.
  if (
    (explicit || !object || determined || /^(?:it|them)$/i.test(object)) &&
    canonicalProposalAction(verb, explicit, text.startsWith(verb))
  )
    return "instruction";
  if (
    /^(?:(?:the|an?) )?(?:[a-z-]+ ){1,3}(?:is|are|has|have|was|were)\b|^(?:the|an?) (?:[a-z-]+ ){1,3}[a-z]+s$/i.test(
      command,
    )
  )
    return "description";
  return "uncertain";
}

export function triagePrerequisites(entry: Entry, compiled: ReturnType<typeof compileExceptions>) {
  const { nodes, scopes, relations, exceptions, diagnostics } = compiled;
  const readings: PrerequisiteReading[] = [];
  if (compiled.coverage.holes || entry.branches?.length) return readings;
  const masked = new Map(scopes.map((s) => [s.id, s.text]));
  const indices = new Map(nodes.map((n, i) => [n.id, i]));
  const prior = new Map<string, number>();
  for (const { kind, from, to } of relations)
    if (kind === "refers" || kind === "candidate" || kind === "continues")
      prior.set(from, indices.get(to)!);
  const notes = new Set(
    diagnostics.filter((d) => d.code === "semantic.unboundException").map((d) => d.source),
  );
  for (const { rule, exception } of exceptions) {
    notes.add(exception.source);
    prior.set(exception.id, indices.get(rule.id)!);
  }
  for (const [index, node] of nodes.entries()) {
    if (node.kind !== "unresolved" || !node.parent || !node.passage) continue;
    const { offset } = node.passage;
    const text = masked.get(node.parent)!.slice(offset, offset + node.end - node.start);
    if (/\?/.test(text)) continue;
    const related = prior.get(node.id);
    if (notes.has(node.source)) readings.push({ index, kind: "exception", related });
    else if (node.reason === "ambiguous") {
      const plain = text.replace(emphasizedKeyword, "$2");
      if (!prerequisite.test(plain)) continue;
      readings.push({
        index,
        kind: compiled.uncertain.has(node.start) ? "uncertain" : classify(plain),
        related,
      });
    }
  }
  return readings;
}

const dependentWords =
  /\b(?:this|that|these|those|they|them|he|him|she|her|us|me|their|his|its|then|also|either|neither|none|nobody|nothing|nowhere|once|whenever)\b/i;

function plainContext(text: string) {
  return (
    /^[a-z][a-z0-9 -]*$/i.test(text) &&
    !/\b(?:examples?|exceptions?|otherwise|else)\b/i.test(text) &&
    !qualifier.test(text) &&
    !referenceCue(text, true) &&
    !dependentWords.test(text)
  );
}

function plainTopic(text: string) {
  return (
    plainContext(text) &&
    !optionalRequirement.test(text) &&
    !/\b(?:for|under|during|in|on|at|per|following|below|next|previous|applies|apply)\b/i.test(text)
  );
}

function applyReviewedScope(scope: ScopeCitation[], reading: ScopeReading, text: string) {
  for (const citation of scope) {
    if (citation.kind === "list") continue;
    const review = reading.citations.find((c) => c.start === citation.start);
    if (!review) return false;
    if (review.role === "topic") {
      if (citation.kind !== "heading" || citation.guarded || !plainTopic(citation.text))
        return false;
      continue;
    }
    if (citation.condition) continue;
    const words = /^for (.+?):?$/i.exec(citation.text)?.[1].toLowerCase();
    if (!words || !englishScope(words, true)) return false;
    const object = / ([a-z]+) only (?:when|if) /i.exec(text)?.[1].toLowerCase();
    if (!object || !words.endsWith(" " + object + "s")) return false;
    citation.condition = { atom: words, positive: true, exception: false };
  }
  return true;
}

// A complete sibling can stay local. An introduction or note may change the rule.
function completeSiblings(text: string) {
  return text.split("\n").every((line) => {
    if (!line.trim()) return true;
    const item = /^(?:[-*+•]|\d+[.)])\s+(.+)[.!]\s*$/.exec(line);
    return item && plainTopic(item[1]);
  });
}

function afterSiblingItems(
  entry: Entry,
  passages: Passage[],
  start: number,
  marker: Passage,
  reviewed: boolean,
) {
  for (const part of passages) {
    if (part.rowIndex < start) continue;
    if (part.rowIndex >= marker.rowIndex || entry.text.slice(start, part.rowIndex).trim()) break;
    if (
      !part.list ||
      part.heading ||
      part.introducesList ||
      part.item?.continuationRows ||
      part.scope.guarded ||
      part.scope.parent !== marker.scope.parent ||
      part.listItems.length !== marker.listItems.length ||
      part.listItems.slice(0, -1).some((owner, index) => owner !== marker.listItems[index])
    )
      break;
    const lineEnd = entry.text.indexOf("\n", part.rowIndex);
    if (
      entry.text.slice(part.rowIndex, lineEnd).trimEnd() !== part.list + part.line ||
      (reviewed && !completeSiblings(part.list.trimStart() + part.line)) ||
      qualifier.test(part.line) ||
      /[<>]/.test(part.line) ||
      [...proseSentences(part.line)].some(({ text }) => hasTrailingException(text, true))
    )
      break;
    start = lineEnd + 1;
  }
  return start;
}

function supportedContext(
  entry: Entry,
  row: Passage,
  scope: ScopeCitation[],
  mode: "classify" | "propose",
  passages: Passage[],
  reviewed: boolean,
) {
  const markers = new Map<number, Passage>();
  for (const part of passages)
    if (part.list && row.listItems.includes(part.rowIndex))
      markers.set(part.rowIndex + part.list.indexOf(part.list.trim()), part);
  let end = 0;
  for (const citation of scope) {
    // A lead may cite only the last sentence of a longer, restrictive introduction.
    const marker = citation.kind === "list" ? markers.get(citation.start) : undefined;
    const gapStart = marker ? afterSiblingItems(entry, passages, end, marker, reviewed) : end;
    const gap = entry.text.slice(gapStart, citation.start).trim();
    if (citation.kind !== "heading" && gap) return false;
    if (end && mode === "propose" && citation.kind === "heading" && !/^#+$/.test(gap)) return false;
    end = citation.end;
    if (citation.kind === "heading") {
      const closing = /^[ \t]+#+[ \t]*(?=\r?\n)/.exec(entry.text.slice(end));
      end += closing?.[0].length ?? 0;
    }
    if (citation.kind === "list") continue;
    const { condition } = citation;
    if (!condition) {
      if (mode !== "classify" || citation.guarded || !plainContext(citation.text.replace(/:$/, "")))
        return false;
    } else if (
      (!/^for /i.test(citation.text) &&
        (!/^(?:if|when|unless) /i.test(citation.text) ||
          dependentWords.test(condition.atom) ||
          readTerms(condition.atom, 0, "if")?.length !== 1)) ||
      (citation.kind === "lead" && !row.list)
    )
      return false;
  }
  const gap = entry.text.slice(end, row.index);
  if (!gap.trim()) return true;
  return (
    mode === "classify" &&
    !row.guards.length &&
    /\n\s*\n\s*$/.test(gap) &&
    !qualifier.test(gap.trimEnd().split("\n").at(-1)!)
  );
}

export function selectPrerequisite(
  entry: Entry,
  compiled: ReturnType<typeof compileExceptions>,
  start: number,
  mode: "propose" | "classify",
  context: boolean,
  scopeReading?: ScopeReading,
) {
  if ("origins" in entry || compiled.uncertain.has(start)) return;
  const reading = triagePrerequisites(entry, compiled).find(
    ({ index }) => compiled.nodes[index].start === start,
  );
  if (
    !reading ||
    reading.related !== undefined ||
    reading.kind !== (mode === "classify" ? "uncertain" : "instruction")
  )
    return;
  const node = compiled.nodes[reading.index];
  if (node.end - start > 4096) return;
  const passages = Array.from(citedPassages(entry));
  const row = passages.find((r) => r.source.line === node.source.line);
  if (!row || row.scope.start !== row.index) return;
  const text = entry.text.slice(start, node.end);
  const scope = context ? scopeContext(entry, compiled, node) : [];
  if (!scope) return;
  const reviewedTopic =
    mode === "classify" && !!scopeReading?.citations.every((c) => c.role === "topic");
  if (scope.length) {
    if (row.wraps || row.continues || row.item?.continuationRows || referenceCue(text, true)) return;
    if (scopeReading && !applyReviewedScope(scope, scopeReading, text)) return;
    const reviewedLead =
      scopeReading && scope.some((c) => c.kind === "lead" && /^for /i.test(c.text));
    if (
      mode === "propose" &&
      !reviewedLead &&
      (row.item?.dependent || (!node.independent && !row.guards.length))
    )
      return;
    if (scope.some((citation) => citation.kind === "heading")) {
      const firstHeading = passages.find((passage) => passage.heading && !passage.listItems.length);
      if (firstHeading && entry.text.slice(0, firstHeading.rowIndex).trim()) return;
    }
    if (!supportedContext(entry, row, scope, mode, passages, !!scopeReading)) return;
  } else if (!node.independent || row.scope.parent || row.scope.kind !== "paragraph") return;
  const sentences = Array.from(proseSentences(row.line));
  const index = sentences.findIndex(
    (s) => s.start + row.index === start && s.text === text && !s.ambiguousBoundary,
  );
  if (index < 0) return;
  if (index > 0) {
    const prior = compiled.nodes[reading.index - 1];
    const previous = sentences[index - 1];
    if (
      mode !== "classify" ||
      prior?.start !== row.index + previous.start ||
      (!/[.!]$/.test(previous.text) &&
        !(reviewedTopic && index === 1 && previous.text.endsWith(";")))
    )
      return;
    if (scope.length) {
      const validPrior = reviewedTopic ? plainTopic : plainContext;
      if (
        !prior.independent ||
        previous.ambiguousBoundary ||
        prior.end !== prior.start + previous.text.length ||
        !validPrior(previous.text.slice(0, -1))
      )
        return;
    } else if (
      prior.kind !== "directive" ||
      !prior.independent ||
      prior.conditions.length ||
      prior.temporal
    )
      return;
  }
  const tail = entry.text.slice(node.end);
  if (hasTrailingException(tail, scope.length > 0)) return;
  if (scopeReading && (row.list || mode === "propose")) {
    const heading = scope.findLast((citation) => citation.kind === "heading");
    const depth =
      passages.find((part) => part.source.line === heading?.source.line)?.heading?.length ?? 6;
    const boundary = passages.find(
      (part) =>
        part.rowIndex > node.end &&
        part.heading &&
        part.heading.length <= depth &&
        !part.listItems.length &&
        !/\b(?:notes?|exceptions?|waivers?)\b/i.test(part.line),
    );
    const siblings = entry.text.slice(node.end, boundary?.rowIndex);
    if (mode === "propose" ? siblings.trim() : !completeSiblings(siblings)) return;
    if (
      boundary &&
      hasTrailingException(entry.text.slice(boundary.index + boundary.line.length), "peer")
    )
      return;
  }
  // Only the shape check may ignore a comma. The evidence still includes it.
  const input = mode === "classify" && scope.length ? text.replace(/, (?=[a-z])/i, " ") : text;
  const match = /^([a-z][a-z0-9 -]+) only (?:when|if) ([a-z][a-z0-9 -]*)[.!]?$/i.exec(input);
  if (!match) return;
  const [, action, condition] = match;
  const command = action.replace(/^(?:you )?must /i, "");
  if (
    [command, condition].some(
      (part) => restriction.test(part) || qualifier.test(part) || dependentWords.test(part),
    ) ||
    /\b(?:a|an|the|is|are|has|have|by|to|on|with|for|in|of|from)$/i.test(condition)
  )
    return;
  if (mode === "propose") {
    if (!/^[a-z]+ (?:the|an?|your) [a-z-]+$/i.test(command)) return;
    const state = / |ed$/i.test(condition) && readTerms(condition, 0, "only");
    if (
      !state &&
      !/^(?:the )?[a-z-]+ [a-z]+s (?:the|an?|your) (?:[a-z-]+ ){0,2}[a-z-]+$/i.test(condition)
    )
      return;
  }
  return { text, scope };
}
