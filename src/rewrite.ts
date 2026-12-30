import type { Location, Source } from "./catalog.ts";

export interface Passage {
  text: string;
  source: Location;
}

export interface RewriteWarning extends Passage {
  /**
   * `missing`: no passage of the new version uses similar words.
   * `qualifier`: a word such as "usually" is gone from the closest passage.
   * `condition`: a word such as "unless" is gone from it.
   * `force`: a word such as "only" is new in it.
   */
  kind: "missing" | "qualifier" | "condition" | "force";
  /** The most similar passage of the new version, when any word matches. */
  closest?: Passage;
}

// Chosen on 16 rewrites with 96 deleted sentences, then checked on 16 others: it found 93%
// of the deletions in both. Heavier rewrites raise more false warnings.
const threshold = 0.32;

// English only. Rewrites by Haiku 5.5 turned defaults into strict rules far more often than they
// lost a rule.
const qualifier =
  /\b(?:usually|generally|typically|normally|often|prefer(?:s|red|ably)?|consider|try to|ideally|by default|(?:where|when|if) (?:possible|needed|necessary|appropriate)|as needed|may|optional(?:ly)?|not (?:necessary|required)|need not|such as|e\.g\.|for example)(?!\w)/i;
const condition = /\b(?:unless|except|if|when|until|before|after|once)\b/i;
const strict = /\b(?:only|always|never|must|forbidden|required)\b/gi;
const negative = /\b(?:not|never|don't|without|no|avoid|forbidden)\b/i;

function changedForce(before: string, after: string): RewriteWarning["kind"] | undefined {
  if (qualifier.test(before) && !qualifier.test(after)) return "qualifier";
  if (condition.test(before) && !condition.test(after)) return "condition";
  const old = new Set(before.toLowerCase().match(strict));
  const added = (after.toLowerCase().match(strict) ?? []).filter((word) => !old.has(word));
  // "Do not" may become "never" or "must not", but a new "only" narrows any rule.
  if (added.includes("only") || (added.length && !old.size && !negative.test(before)))
    return "force";
}

const marker = /^(?:[-+*•]|\d+[.)])\s+(?:\[[ x]\]\s+)?/i;
const fence = /^(`{3,}|~{3,})/;
const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

function terms(text: string) {
  const words = text.toLowerCase().match(/[\p{L}\p{N}_]+(?:[-./][\p{L}\p{N}_]+)*/gu) ?? [];
  return new Set([...words, ...words.slice(1).map((word, i) => words[i] + " " + word)]);
}

interface Paragraph {
  text: string;
  starts: { offset: number; line: number; column: number }[];
}

/** Sentences of prose, with wrapped lines joined, and single lines of code, tables and headings. */
function passages({ path, text }: Source) {
  const result: (Passage & { heading: boolean })[] = [];
  let paragraph: Paragraph = { text: "", starts: [] };
  function flush() {
    for (const { segment, index } of segmenter.segment(paragraph.text)) {
      const start = paragraph.starts.findLast(({ offset }) => offset <= index)!;
      result.push({
        text: segment.trim(),
        source: { path, line: start.line, column: start.column + index - start.offset },
        heading: false,
      });
    }
    paragraph = { text: "", starts: [] };
  }
  let open: string | undefined;
  for (const [i, row] of text.split(/\r?\n/).entries()) {
    const content = row.trim();
    const column = row.length - row.trimStart().length + 1;
    const mark = fence.exec(content)?.[1];
    if (mark && (!open || content === open)) {
      flush();
      open = open ? undefined : mark;
    } else if (open || /^(?:#{1,6}\s|\|)/.test(content)) {
      flush();
      const heading = !open && content.startsWith("#");
      if (content) result.push({ text: content, source: { path, line: i + 1, column }, heading });
    } else {
      const item = marker.exec(content)?.[0].length ?? 0;
      if (!content || item) flush();
      if (paragraph.text) paragraph.text += " ";
      paragraph.starts.push({ offset: paragraph.text.length, line: i + 1, column: column + item });
      paragraph.text += content.slice(item);
    }
  }
  flush();
  return result.map((passage) => ({ ...passage, terms: terms(passage.text) }));
}

/**
 * Lists passages of `before` that `after` may have lost or made stricter. It compares wording,
 * not meaning: a listed passage may survive as a paraphrase, and a change that keeps the same
 * words is not listed.
 */
export function checkRewrite(before: Source, after: Source): RewriteWarning[] {
  const left = passages(before);
  const right = passages(after);
  const total = left.length + right.length;
  const uses = new Map<string, number>();
  for (const passage of [...left, ...right])
    for (const term of passage.terms) uses.set(term, (uses.get(term) ?? 0) + 1);
  const weights = new Map<string, number>();
  for (const [term, count] of uses)
    weights.set(term, (Math.log((1 + total) / (1 + count)) + 1) ** 2);
  const length = (set: Set<string>) =>
    Math.sqrt([...set].reduce((sum, term) => sum + weights.get(term)!, 0));
  const lengths = right.map((passage) => length(passage.terms));
  const containing = new Map<string, number[]>();
  for (const [i, passage] of right.entries())
    for (const term of passage.terms) {
      const found = containing.get(term);
      if (found) found.push(i);
      else containing.set(term, [i]);
    }
  const shared = new Float64Array(right.length);
  return left.flatMap(({ heading, terms: own, text, source }) => {
    // One word, a brace or a heading states no rule on its own.
    if (heading || own.size < 3) return [];
    const size = length(own);
    let best = 0;
    let bestIndex = -1;
    const candidates: number[] = [];
    for (const term of own) {
      const weight = weights.get(term)!;
      for (const i of containing.get(term) ?? []) {
        if (shared[i] === 0) candidates.push(i);
        shared[i] += weight;
      }
    }
    for (const i of candidates) {
      const similarity = shared[i] / (size * lengths[i] || 1);
      shared[i] = 0;
      // Term order can surface a later passage first.
      if (similarity > best || (similarity === best && i < bestIndex)) {
        best = similarity;
        bestIndex = i;
      }
    }
    const match = right[bestIndex];
    const closest = match && { text: match.text, source: match.source };
    const kind =
      best < threshold || !closest ? "missing" : changedForce(text, closest.text);
    return kind ? [{ kind, text, source, ...(closest && { closest }) }] : [];
  });
}
