import { normalizeAtom } from "./atoms.ts";
import { englishVerbs } from "./english-verbs.ts";
import { englishObject, modal, modalCue, politePrefix, uncertainList } from "./modal.ts";
import type { Entry, Location } from "./catalog.ts";
import type { Norm } from "./logic.ts";
import { atxHeading, atxTitle, lines, promptLines, prohibitionHeading, type MarkdownLine } from "./markdown.ts";

interface Span {
  id: string;
  entryId: string;
  source: Location;
  endColumn: number;
}
export interface ClauseCondition {
  atom: string;
  /** Normalized atom for comparing conditions. Absent when it equals `atom`. */
  key?: string;
  positive: boolean;
  exception: boolean;
  /** Conditions with the same number in a clause are alternatives. All other conditions still apply. */
  anyOf?: number;
}
export interface Clause extends Span {
  action: string;
  norm: Norm;
  conditions: ClauseCondition[];
  frequency?: "always";
}
export interface Abstention extends Span {
  reason: "ambiguous" | "question" | "dynamic" | "unsupported";
}
export interface ClauseAnalysis {
  clauses: Clause[];
  abstentions: Abstention[];
}

const nonVerbs = new Set(
  "a about above across after again against agent agents all almost along also always am an and another any are around as at bad be because been before being below best better between black blue both but by can cannot cease common could dare dead did direct dirty do does done each either else even ever every explicit extra fail false fast few final first flaky for forget fresh from full good gray green grey had has have he her here hers hesitate high him his how however i if in instead internal into is it its just last least legacy less local long low manual many may me might minimal missing modern more most much must my native necessary need neglect neither never new next no nor normal not now of off official old on once one only onto optional or orange original other our out over own pending per personal pink plain prefer private production project prompts public rather raw ready real recent red refuse regular related relevant remote required rule rules same second secret sensitive shall she short should simple since single slow small so some special specific stable staging stale standard static still stop strict strong such team temporary than that the their them then there these they third this those though thrice through to together too true twice under unique unless until unused up upon us useful user users valid very was we weak were what when where whether which while white who whom whose why will with within without would wrong yellow yet you your".split(
    " ",
  ),
);

// After an explicit modal the next word is the verb. Without a verb list, accept
// only a base form: no inflection, adverb or adjective ending, no noun ending.
export function plausibleVerb(word: string) {
  return (
    /^\p{Ll}{3,}$/u.test(word) &&
    !nonVerbs.has(word) &&
    !/(?:ing|ed|en|ly|ous|ful|less|able|ible|al|ic|tion|sion|ment|ness|ity|[^s]s)$/.test(word)
  );
}

const nounPhraseStart =
  /^(?:the|a|an|every|each|any|all|no|this|that|these|those|your|its|their|our|my|about|across|after|against|at|before|by|for|from|in|into|of|on|onto|over|through|to|under|via|with|within|without)$/i;

const verbModal =
  /^(?:must never|must not|mustn['’]t|do not|don['’]t|never|must always|always|must) $/i;

const onlyRestriction =
  /(?<![\p{L}\p{M}-])only(?![\p{L}\p{M}])(?![\W_]* [\W_]*(?:if|when|while)(?![\p{L}\p{M}]))/iu;

// "avoid overlapping writes" negates "overlap writes". A noun phrase has no verb to negate.
function avoided(word: string) {
  const lower = word.toLowerCase();
  if (lower === "doing") return "do";
  const stem = /^(\p{L}{2,})ing$/u.exec(lower)?.[1];
  if (!stem) return;
  const undoubled = /([^aeiouylsfz])\1$/u.test(stem) ? stem.slice(0, -1) : undefined;
  return [stem, stem + "e", undoubled].find((base) => base && englishVerbs.has(base)) ?? undoubled;
}

const plainWords = /^[\p{L}\p{N}][\p{L}\p{N}'’_-]*(?: [\p{L}\p{N}'’_-]+){0,4}$/u;
const alternativesBoundary =
  /(?<![\p{L}\p{M}])(?:and|but|nor|not|no|never|only|either|neither|both|all|any|each|every|some|except|otherwise|else|if|when|unless|without)(?![\p{L}\p{M}])|n['’]t\b/iu;

// A possible second command is enough to abstain, even for verbs we
// don't accept as standalone imperatives.
function plainObject(item: string) {
  if (!plainWords.test(item) || /\bor\b/i.test(item)) return false;
  return item.toLowerCase().split(" ").every((word) =>
    !/^(?:will|would|shall|should|can|could|may|might|must|cannot|copy)$|['’](?:ll|d)$/.test(word) &&
    !isActionVerb(word) && !assistedVerbs.has(word) && !avoided(word)
  );
}

// Not (A or B) is not A and not B, so a negated list of alternatives keeps its words as one action.
function negatedAlternatives(object: string[]) {
  const text = object.join(" ");
  if (alternativesBoundary.test(text)) return false;
  const items = text.split(/,? or |, /i);
  return (
    items.length > 1 &&
    / or [^,]+$/i.test(text) &&
    items.every(plainObject)
  );
}

// "Use pnpm, not npm" is one choice made for the reader, the same as "use pnpm instead of npm".
function contrastedChoice(norm: Norm, frequency: unknown, object: string[]) {
  if (norm !== "must" || frequency) return false;
  const [head, ...rest] = object.join(" ").split(", not ");
  return rest.length === 1 && plainObject(head) && plainObject(rest[0]) &&
    !alternativesBoundary.test(head + " " + rest[0]);
}

export function isActionVerb(word: string) {
  const lower = word.toLowerCase();
  return englishVerbs.has(lower);
}

const guard =
  /(?:^| )(except when|except if|unless|without|if|when|(?<!\ba (?:little |short |long |good )?)while) /i;
export const conditionalSeparator = /^then(?: |$)/i;
const unsupportedQualifier =
  /(?<![\p{L}\p{M}])(?:only (?:if|when|while)|before|after|until)\b/iu;
// "Name tests after the scenario they exercise" names a thing for another. Any other
// "after" may order two events, which the clause model reads elsewhere or not at all.
const namedAfter =
  /^name \p{L}+(?: \p{L}+){0,2} after (?:the|a|an|its|their|each|your) \p{L}+(?: \p{L}+){0,2} (?:they|it) \p{L}+[.!;]?$/iu;
export function startsWithGuard(text: string) {
  return guard.exec(text)?.index === 0;
}

export function keyOf(atom: string) {
  const key = normalizeAtom(atom);
  return key === atom ? {} : { key };
}

export function keyedClause(clause: Clause): Clause {
  return {
    ...clause,
    conditions: clause.conditions.map((c) => ({ ...c, atom: c.key ?? c.atom })),
  };
}

function condition(word: string, value: string): ClauseCondition | undefined {
  const exception = !["if", "when", "while"].includes(word.toLowerCase());
  if (
    !value ||
    guard.test(value) ||
    /[,;:]|\b(?:and|or|nor|not only)\b/i.test(value)
  )
    return;
  const expanded = value.replace(/\b(is|are|has|have|was|were)n['’]t\b/gi, "$1 not");
  const atom = expanded.replace(/\b(?:no|not) /i, "");
  if (!atom || /\b(?:no|not|never)\b|n['’]t\b/i.test(atom)) return;
  return { atom, ...keyOf(atom), positive: (atom === expanded) !== exception, exception };
}

export function headerCondition(title: string) {
  const match = guard.exec(title);
  if (
    !match ||
    match.index ||
    /^without$/i.test(match[1]) ||
    /[?\uFFFC]|\{\{|\$\{/.test(title) ||
    unsupportedQualifier.test(title)
  )
    return;
  return condition(match[1], title.slice(match[0].length).replace(/[,:]$/, "").trim());
}

const assistedVerbs = new Map<string, [canonical: string, bareObject?: RegExp]>([
  ["annotate", ["annotate", /^(?:(?:a|an|the|this|that|these|those|your) \S|section [\p{L}\d]+$)/iu]],
  ["cap", ["cap", englishObject]],
  ["explain", ["explain", englishObject]],
  ["flag", ["flag", englishObject]],
  ["mark", ["mark", englishObject]],
  ["stay", ["stay", /^silent(?: on \S.*)?$/i]],
]);

export function parseAssistedAction(text: string, explicit: boolean) {
  const parsed = parse(text, explicit ? "explicit" : "bare");
  if (typeof parsed !== "string") return parsed;
}

function parse(
  text: string,
  assisted?: "bare" | "explicit",
  listedVerbs = false,
): Omit<Clause, keyof Span> | Abstention["reason"] {
  if (/\?/.test(text)) return "question";
  if (/\{\{|\$\{/.test(text)) return "dynamic";
  const naming = namedAfter.test(text);
  if (unsupportedQualifier.test(naming ? text.replace(/ after /i, " ") : text)) return "ambiguous";
  const conditions: ClauseCondition[] = [];

  let command = text
    .replace(/[.!;]$/, "")
    .replace(/^(?:okay|ok), /i, "")
    .replace(politePrefix, "")
    .replace(/,? please$/i, "");
  const first = guard.exec(command);
  const absence = /^without$/i;
  if (first?.index === 0) {
    if (absence.test(first[1])) return "ambiguous";
    const end = command.search(/[,:]/);
    if (end < 0) return "ambiguous";
    const term = condition(first[1], command.slice(first[0].length, end).trim());
    if (!term) return "ambiguous";
    conditions.push(term);
    command = command
      .slice(end + 1)
      .trim()
      .replace(conditionalSeparator, "");
  }
  const last = guard.exec(command);
  if (last) {
    const term = condition(last[1], command.slice(last.index + last[0].length));
    if (!term) return "ambiguous";
    conditions.push(term);
    command = command.slice(0, last.index).replace(/,$/, "");
  }
  command = command.replace(politePrefix, "");
  const direct = command.replace(/^you /i, "");
  const rule = modal.find(([, pattern]) => pattern.test(direct));
  if (last && absence.test(last[1]) && rule?.[0] !== "mustNot") return "ambiguous";
  if (!rule && command !== direct) return "unsupported";
  if (rule?.[0] === "may" && (/^(?:can|may) /i.test(command) || /^can /i.test(direct)))
    return "ambiguous";
  const body = rule ? direct.replace(rule[1], "") : direct;
  const [head, ...object] = body.split(" ");
  const verb = head.toLowerCase();
  if (/^no /i.test(direct) && !rule) return "unsupported";
  if (!/^\p{L}+$/u.test(verb) || /^(?:not|no|never|only|always)$/.test(verb))
    return "ambiguous";
  const assistedVerb = assisted ? assistedVerbs.get(verb) : undefined;
  const modalVerb =
    !listedVerbs && rule && (rule[0] === "must" || rule[0] === "mustNot") &&
    verbModal.test(direct.slice(0, direct.length - body.length)) &&
    nounPhraseStart.test(object[0] ?? "") && plausibleVerb(head);
  const listed = englishVerbs.has(verb);
  const negated = verb === "avoid" ? avoided(object[0] ?? "") : undefined;
  const norm = negated ? "mustNot" : (rule?.[0] ?? "must");
  const objectList = norm === "mustNot" && (listed || verb === "copy") &&
    negatedAlternatives(negated ? object.slice(1) : object);
  if (
    !listed &&
    !objectList &&
    !naming &&
    !modalVerb &&
    (!assistedVerb || (assisted === "bare" && !assistedVerb[1]?.test(object.join(" "))))
  )
    return "unsupported";
  if (verb === "avoid" && (!negated || (rule && (rule[0] !== "must" || rule[2])))) return "ambiguous";
  if (onlyRestriction.test(body)) return "ambiguous";
  if (
    !rule &&
    /\b(?:is|are|has|was|were|failed|succeeded|requires)(?!\p{L})/iu.test(
      body,
    )
  )
    return "unsupported";
  if (
    /[,;:]|(?<![\p{L}\p{M}])(?:and|or|but|except|otherwise)(?![\p{L}\p{M}])/iu.test(body) &&
    !(
      !conditions.length &&
      (objectList || (verb === "use" && contrastedChoice(norm, rule?.[2], object)))
    )
  )
    return "ambiguous";
  const action = negated
    ? [negated, ...object.slice(1)].join(" ")
    : [assistedVerb?.[0] ?? verb, ...object].join(" ");
  const frequency = rule?.[2];
  return { action, norm, conditions, ...(frequency && { frequency }) };
}

export const restriction =
  /(?<![\p{L}\p{M}])(?:if|when|while|unless|except|without|only|no|not|never|always|cannot|must|may|before|after|until|or|and|but|nor|neither|then)(?![\p{L}\p{M}])|n['’]t\b|[,;:!?]/iu;
export const quantified = /(?<![\p{L}\p{M}])for (?:each|every) /iu;
const prerequisiteBoundary =
  /\b(?:nobody|nothing|none|nowhere|else|otherwise|provided|whenever|once|please|this|that|these|those|assuming|(?:as|so) long as|on condition|subject to|contingent (?:on|upon)|in case)\b/i;

// A necessary condition rules out the action when absent. It grants no permission.
export function parsePrerequisite(sentence: string) {
  const text = sentence.replaceAll("**", "").replace(/\s+/g, " ").trim().replace(/[.!;]$/, "");
  const [command, atom, extra] = text.split(/ only (?:if|when) /i);
  if (!atom || extra !== undefined || !englishVerbs.has(command.split(" ", 1)[0].toLowerCase()))
    return;
  for (const part of [command, atom])
    if (
      !/^[\p{L}0-9]+(?:[-_][\p{L}0-9]+)*(?: [\p{L}0-9]+(?:[-_][\p{L}0-9]+)*)*$/u.test(part) ||
      prerequisiteBoundary.test(part) ||
      restriction.test(part) ||
      quantified.test(part)
    )
      return;
  if (/\b(?:can|could|will|would|should|do|does|did)$/i.test(atom)) return;
  // In "Build logs appear", the action word modifies the subject. Look for
  // a descriptive predicate, since a command can also take a compound object.
  if (/^\S+ (?:\S+ )+(?:appear|disappear|occur|exist|remain|happen|seem)(?: |$)/i.test(command))
    return;
  const parsed = parse(command);
  if (typeof parsed === "string" || parsed.norm !== "must" || parsed.conditions.length) return;
  return {
    action: parsed.action,
    norm: "mustNot" as const,
    conditions: [{ atom, ...keyOf(atom), positive: false, exception: false }],
  };
}

const marker = /^\s*(?:[-+*•]|\d+[.)])\s+(?:\[ \]\s+)?/;
const checked = /^\[x\] /i;

export function checkedListItem(line: string) {
  const list = marker.exec(line);
  return !!list && checked.test(line.slice(list[0].length));
}
const example = /^(?:examples?|for example|e\.g\.)(?:\s|[,:.]|$)/i;
const exampleLead = /^(?:\s|\*\*)*[ef]/i;
export function isExample(text: string) {
  if (!exampleLead.test(text)) return false;
  return example.test(text.replace(/\*\*/g, "").replace(/\s+/g, " ").trim());
}

export function* proseSentences(line: string) {
  let start: number | undefined;
  let ambiguousBoundary = false;
  for (const match of line.matchAll(/\S.*?(?:[.!?;](?:\*\*)?(?=\s|$)|$)/gu)) {
    start ??= match.index;
    const end = match.index + match[0].length;
    if (end < line.length) {
      const after = line.slice(end);
      if (/\b(?:e\.g|i\.e)\.$/i.test(match[0])) continue;
      if (/(?:\p{Lu}\.){2,}(?:\*\*)?$/u.test(match[0])) {
        const boundary = initialsBoundary(line.slice(start, end), after);
        if (boundary !== "split") {
          ambiguousBoundary ||= boundary === "ambiguous";
          continue;
        }
      } else if (/\b\p{Lu}{2}\.$/u.test(match[0]) && /^\s+\p{Lu}{2}\./u.test(after)) continue;
    }
    const opening = line.startsWith("**", start) ? 2 : 0;
    const text = line.slice(start + opening, end);
    if (isExample(text)) break;
    yield { text, start: start + opening, ambiguousBoundary };
    start = undefined;
    ambiguousBoundary = false;
  }
}

function initialsBoundary(before: string, after: string) {
  const next = /^\s+(?:\*\*)?(\p{Lu}[^.!?;]*[:.!?;]?)/u.exec(after);
  if (!next) return "join";
  const earlier = normalizeProse(before);
  if (startsWithGuard(earlier) && !/[,:]/.test(earlier)) return "join";
  const phrase = normalizeProse(next[1]);
  const cue = modalCue(phrase);
  if (modal.some(([, pattern]) => pattern.test(cue)) || startsWithGuard(cue)) return "split";
  const verb = /^(\p{L}+)(?=[\s.!?;:]|$)/u.exec(cue);
  if (!verb || !isActionVerb(verb[1])) return "join";
  const rest = cue.slice(verb[0].length).trim().replace(/[.!?;]$/, "");
  if (
    politePrefix.test(phrase) ||
    /^(?:(?:the|a|an|this|that|these|those) |(?:it|them)$)/i.test(rest)
  )
    return "split";
  return rest || phrase.endsWith(":") || guard.test(earlier) ? "ambiguous" : "split";
}

export interface ProseRow {
  prohibition?: Location;
  introducesList: boolean;
  heading?: string;
  list?: string;
  listItems: number[];
  explicitListDepth?: number;
  rowIndex: number;
  line: string;
  /** The line with its single-token code spans in place of the mask. Same offsets as `line`. */
  code?: string;
  index: number;
  source: Location;
}

export const unsupportedScope =
  /(?<![\p{L}\p{M}])(?:only\s+(?:if|when|while|after|before)|for (?:each|every))\b/iu;

export function proseGuard(
  row: ProseRow,
  sentences = !row.heading && (row.introducesList || /[,:](?:\*\*)?$/.test(row.line))
    ? Array.from(proseSentences(row.line))
    : [],
) {
  const { line, heading, introducesList, listItems, explicitListDepth } = row;
  const last = introducesList ? sentences.at(-1) : undefined;
  const intro = introducesList && sentences.length > 1 ? last : undefined;
  const ambiguous = last?.ambiguousBoundary;
  const title = normalizeProse(intro?.text ?? line);
  const unsupported =
    unsupportedScope.test(title) ||
    /^(?:before|after|until) /i.test(title);
  const guarded =
    (introducesList && (ambiguous || uncertainList(title))) ||
    ((!!heading || ((introducesList || sentences.length === 1) && /[,:]$/.test(title))) &&
      (unsupported ||
        (startsWithGuard(title) && !(heading && /^when to /i.test(title))) ||
        /^(?:else|otherwise)\b/i.test(title)));
  return {
    intro,
    title,
    unsupported,
    ambiguous,
    guarded,
    owners:
      guarded && !intro && explicitListDepth !== undefined
        ? listItems.slice(0, explicitListDepth)
        : listItems,
  };
}

type HeadingLine = MarkdownLine & { setextHeading?: string };

function* withSetextHeadings(rows: Iterable<MarkdownLine>): Generator<HeadingLine> {
  let prior: MarkdownLine | undefined;
  for (const row of rows) {
    if (
      prior &&
      row.setextUnderline &&
      prior.headingOffset === undefined &&
      prior.index + prior.line.length + 1 === row.index &&
      prior.listItems?.at(-1) === row.listItems?.at(-1)
    ) {
      yield { ...prior, setextHeading: row.setextUnderline };
      prior = undefined;
    } else {
      if (prior) yield prior;
      prior = row;
    }
  }
  if (prior) yield prior;
}

// A code span that names one thing has nothing inside that could hide a list,
// a negation or a condition, so it can stay in the action.
const namedCode = /^`[^\s`,;:?!{}$]+`$/u;

function readsAsName(span: string) {
  return (
    namedCode.test(span) &&
    ![restriction, unsupportedQualifier, guard].some((hidden) => hidden.test(span))
  );
}

const quoteOrTick = /["'“”«»‘’`]/;

function countNewlines(text: string, from: number, to: number) {
  let count = 0;
  let at = text.indexOf("\n", from);
  while (at !== -1 && at < to) {
    count++;
    at = text.indexOf("\n", at + 1);
  }
  return count;
}

export function* proseRows(
  entry: Entry,
  contextual = false,
  {
    inlineComments = false,
    setextHeadings = false,
    includeTables = false,
    excludeExampleBlocks = false,
  } = {},
): Generator<ProseRow> {
  const file = { path: entry.source.path, text: entry.text };
  let example: { depth: number; owner?: number } | undefined;
  let prohibition = entry.enclosingProhibition;
  let labelledExample: { owner?: number; hasBody: boolean } | undefined;
  let previous = 0;
  let lineNumber = entry.source.line;
  const markdownLines = contextual
    ? promptLines(file, { prose: true, inlineComments })
    : lines(file, { skipComments: true });
  const visibleLines: Iterable<HeadingLine> = setextHeadings
    ? withSetextHeadings(markdownLines)
    : markdownLines;
  for (const {
    line,
    index,
    listItems = [],
    explicitListDepth,
    setextHeading,
    followsFence,
    headingOffset = contextual ? undefined : 0,
  } of visibleLines) {
    const owner = listItems.at(-1);
    lineNumber += countNewlines(entry.text, previous, index);
    previous = index;
    const column = lineNumber === entry.source.line ? entry.source.column : 1;
    const atx = headingOffset === undefined ? null : atxHeading.exec(line.slice(headingOffset));
    const heading = atx?.[2] ?? setextHeading;
    const list = marker.exec(line)?.[0];
    const prefix = atx
      ? headingOffset! + atx[1].length
      : list?.length ?? line.length - line.trimStart().length;
    if (example?.owner !== undefined && !listItems.includes(example.owner)) example = undefined;
    let title: string | undefined;
    if (heading) {
      const depth = heading.length;
      if (example && (owner !== example.owner || depth > example.depth)) continue;
      title = atx ? atxTitle(atx[3]) : line.slice(prefix).trimEnd();
      if (owner === undefined) {
        prohibition = prohibitionHeading(prohibition, depth, title, () => ({
          path: file.path, line: lineNumber, column: column + prefix,
        }));
      }
      example = isExample(title) ? { depth, owner } : undefined;
    }
    if (
      example ||
      /^\s*>/.test(line) ||
      (!includeTables && /^\s*\|/.test(line)) ||
      (!contextual && /^(?: {4}|\t)/.test(line))
    )
      continue;
    const prose = title ?? line.slice(prefix);
    if (labelledExample?.owner !== undefined && !listItems.includes(labelledExample.owner))
      labelledExample = undefined;
    if (labelledExample && !heading) {
      if (prose.trim()) labelledExample.hasBody = true;
      else if (labelledExample.hasBody || followsFence) labelledExample = undefined;
      continue;
    }
    labelledExample = undefined;
    if (!heading && checked.test(prose)) continue;
    if (!heading && isExample(prose) && !(includeTables && prose.includes("|"))) {
      if ((includeTables || excludeExampleBlocks) && prose.replaceAll("**", "").trimEnd().endsWith(":"))
        labelledExample = { owner, hasBody: false };
      continue;
    }

    // Mask embedded examples without exposing their sentence boundaries or shifting UTF-16 offsets.
    let visible = prose;
    let readable = prose;
    if (quoteOrTick.test(prose)) {
      const named: { offset: number; text: string }[] = [];
      visible = prose.replace(
        /“[^”]*”|«[^»]*»|‘(?:[^’]|(?<=[\p{L}\p{M}\p{N}])’(?=[\p{L}\p{M}\p{N}]))*’|"(?:\\.|[^"\\])*"|(?<!\S)'(?:\\.|[^'\\]|(?<=[\p{L}\p{M}\p{N}])'(?=[\p{L}\p{M}\p{N}]))*'(?![\p{L}\p{M}\p{N}])|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/gu,
        (quote: string, _ticks: string | undefined, offset: number) => {
          const standalone =
            !offset &&
            (quote.length === prose.length ||
              (/[.!?].$/.test(quote) && /\s/.test(prose[quote.length])));
          if (!standalone && !heading && readsAsName(quote)) named.push({ offset, text: quote });
          return (standalone && !heading ? " " : "\uFFFC").repeat(quote.length);
        },
      );
      const unclosed = visible.search(/["“”«»‘`]|(?:^|\s)'/);
      if (unclosed >= 0) {
        if (heading) {
          visible = visible.slice(0, unclosed) + "\uFFFC".repeat(visible.length - unclosed);
        } else if (includeTables && visible.includes("|")) {
          const quoteStart = unclosed + Number(/\s/.test(visible[unclosed]));
          visible = visible.slice(0, quoteStart) + "\uFFFC" + visible.slice(quoteStart + 1);
        } else continue;
      }
      readable = visible;
      for (const { offset, text } of named)
        if (unclosed < 0 || offset < unclosed)
          readable = readable.slice(0, offset) + text + readable.slice(offset + text.length);
    }
    const skip = visible.length - visible.trimStart().length;
    if (heading || visible.trim())
      yield {
        prohibition: list && owner === index ? prohibition?.source : undefined,
        introducesList:
          /(?::|\bthe following)(?:\*\*)?$/i.test(visible.trim()) &&
          marker.test(entry.text.slice(index + line.length + 1)),
        heading,
        list,
        listItems,
        explicitListDepth,
        rowIndex: index,
        line: visible.trim(),
        ...(readable !== visible && { code: readable.trim() }),
        index: index + prefix + skip,
        source: { path: entry.source.path, line: lineNumber, column: column + prefix + skip },
      };
  }
}

export function* proseLines(entry: Entry) {
  for (const { heading, line, index, source } of proseRows(entry))
    if (!heading) yield { line, index, source };
}

const nonAscii = /\P{ASCII}/u;
const multiSpace = /[\t\r\n\f\v]|  +/;

function normalizePlain(part: string) {
  const hasNonAscii = nonAscii.test(part);
  let out = hasNonAscii ? part.normalize() : part;
  if (out.includes("**")) out = out.replaceAll("**", "");
  if (hasNonAscii || multiSpace.test(out)) out = out.replace(/\s+/g, " ");
  return out;
}

export function normalizeProse(text: string) {
  // Restored code spans are literal, including Markdown markers and Unicode spelling.
  if (!text.includes("`")) return normalizePlain(text).trim();
  return text
    .replace(/`[^`]*`|[^`]+/g, (part) => (part.startsWith("`") ? part : normalizePlain(part)))
    .trim();
}

function ownedProse(row: ProseRow, next?: ProseRow) {
  return !!next && !next.heading && !next.list && next.listItems.at(-1) === row.rowIndex;
}

export function prohibitedContinuation(row: ProseRow, next: ProseRow) {
  if (!ownedProse(row, next) || next.source.line !== row.source.line + 1) return;
  const sentences = Array.from(proseSentences(next.line));
  if (sentences.length !== 1 || sentences[0].ambiguousBoundary) return;
  if (startsWithGuard(normalizeProse(next.line))) return next.line;
}

/** A place or time before the first command, as in "On macOS, ...". */
const leadingScope = /^(?:on|in|for|during|at|within|under|with|outside|inside) [^,;]+, /i;

// A spaced em or en dash joins a command to a reason or to another command. Unspaced
// dashes, ranges and hyphenated words stay inside a word, and code spans and quotes
// reach this point already masked.
const spacedDash = /(?<=\S)[ \t]+[–—][ \t]+(?=\S)/gu;
// A tail that opens with a modal, a condition, a preposition or a conjunction, or that ends
// in "only", restricts or extends the command before it. A tail that opens with a subject is a reason.
const restrictsCommand =
  /^(?:and|but|or|nor|not|no|never|always|only|also|even|just|then|instead|otherwise|rather|except|unless|if|when|while|until|before|after|without|in|on|at|for|from|with|within|during|outside|inside|across|under|over|per|via|by|to|of|as|into|onto|among|between|throughout|around)(?![\p{L}\p{M}])|(?<![\p{L}\p{M}])only[.!;]?$/iu;
const boldTitle = /^[^*]+\*\*$|^\*\*[^*]+\*\*$/;

function explicitCue(text: string) {
  const cue = modalCue(text);
  return modal.some(([, pattern]) => pattern.test(cue));
}

function leadsWithScope(text: string) {
  return startsWithGuard(text) || /^(?:before|after|until) /i.test(text);
}

interface Cut {
  start: number;
  end: number;
  text: string;
}

// Cut a sentence at its dashes into commands that each start with an explicit cue,
// then reasons. A dash that may restrict a command, or a condition that may govern
// more than one command, leaves the whole sentence unresolved.
function dashes(
  sentence: string,
  prohibited: boolean,
): "unclear" | { directives: Cut[]; asides: Cut[] } | undefined {
  // A dash inside brackets belongs to the phrase it sits in.
  const joints = [...sentence.matchAll(spacedDash)].filter(
    ({ index }) =>
      !/[([{]/.test(sentence.slice(0, index).replace(/[([{][^()[\]{}]*[)\]}]/g, "")),
  );
  if (!joints.length) return;
  const cuts: Cut[] = [];
  let start = 0;
  for (const [end, next] of [
    ...joints.map((joint) => [joint.index, joint.index + joint[0].length]),
    [sentence.length, 0],
  ]) {
    const raw = sentence.slice(start, end);
    cuts.push({ start: start + (raw.startsWith("**") ? 2 : 0), end, text: normalizeProse(raw) });
    start = next;
  }
  const [head, ...rest] = cuts;
  const verb = head.text.replace(politePrefix, "").split(" ", 1)[0].toLowerCase();
  const cued = prohibited
    ? isActionVerb(verb)
    : explicitCue(head.text) || isActionVerb(verb) || leadsWithScope(head.text);
  // A bold phrase before a dash is a title unless it already holds an explicit cue.
  if (!cued || (boldTitle.test(sentence.slice(0, joints[0].index)) && !explicitCue(head.text))) return;
  const directives = [head];
  const asides: Cut[] = [];
  for (const cut of rest) {
    if (explicitCue(cut.text)) {
      if (asides.length) return "unclear";
      directives.push(cut);
    } else if (restrictsCommand.test(cut.text) || guard.test(cut.text) || unsupportedQualifier.test(cut.text))
      return "unclear";
    else asides.push(cut);
  }
  if (
    directives.length > 1 &&
    (prohibited ||
      leadsWithScope(head.text) ||
      directives.slice(1).some(({ text }) => guard.test(text) || unsupportedQualifier.test(text)))
  )
    return "unclear";
  return { directives, asides };
}

// Split only whole directives. A shared object, trailing guard or shared
// negative leaves the scope uncertain, so keep one abstention for the sentence.
function commands(sentence: string, prohibited: boolean, listedVerbs: boolean) {
  const cut = dashes(sentence, prohibited);
  if (cut === "unclear") return;
  const asides = (cut?.asides ?? []).map(({ start, end, text }) => {
    const result: Abstention["reason"] = isActionVerb(text.split(" ", 1)[0].toLowerCase())
      ? "ambiguous"
      : "unsupported";
    return { start, end, result };
  });
  if (prohibited) {
    const [head] = cut?.directives ?? [
      { start: 0, end: sentence.length, text: normalizeProse(sentence) },
    ];
    if (!englishVerbs.has(head.text.split(/[ .!;]/, 1)[0].toLowerCase())) return;
    return [
      { start: head.start, end: head.end, result: parse("Do not " + head.text, undefined, listedVerbs) },
      ...asides,
    ];
  }
  const parts: { start: number; end: number; result: ReturnType<typeof parse> }[] = [];
  for (const { start, end } of cut?.directives ?? [{ start: 0, end: sentence.length }]) {
    const part = joined(sentence, start, end, listedVerbs);
    // "Always run tests — never on production": a cue without a command may restrict the head.
    if (!part || (parts.length && part.some(({ result }) => typeof result === "string"))) return;
    parts.push(...part);
  }
  return [...parts, ...asides];
}

function joined(sentence: string, from: number, to: number, listedVerbs: boolean) {
  const parts: { start: number; end: number; result: ReturnType<typeof parse> }[] = [];
  let start = from;
  function append(end: number) {
    const raw = sentence.slice(start, end);
    parts.push({
      start: start + (raw.startsWith("**") ? 2 : 0),
      end,
      result: parse(normalizeProse(raw), undefined, listedVerbs),
    });
  }
  for (const join of sentence.slice(from, to).matchAll(/,?\s+and\s+/giu)) {
    append(from + join.index);
    start = from + join.index + join[0].length;
  }
  append(to);
  if (parts.length === 1) return parts;
  const first = parts[0].result;
  if (typeof first === "string") return [{ start: from, end: to, result: first }];
  if (
    first.norm !== "must" ||
    first.conditions.length > 1 ||
    (first.conditions.length && guard.exec(normalizeProse(sentence.slice(from, to)))?.index !== 0)
  )
    return;
  for (let index = 1; index < parts.length; index++) {
    const command = parts[index].result;
    if (
      typeof command === "string" ||
      (command.norm !== "must" && index < parts.length - 1) ||
      command.conditions.length ||
      command.action.includes(" ") !== first.action.includes(" ")
    )
      return;
    command.conditions = first.conditions;
  }
  return parts;
}

const singleLineBlock = /^(?:[#|>~`]|[-+*•](?:\s|$)|\d+[.)](?:\s|$)|\[x\] )/i;

function fastSingleRow(entry: Entry): ProseRow[] | undefined {
  const { text } = entry;
  if (
    /[\r\n\t]/.test(text) ||
    text.includes("<!--") ||
    quoteOrTick.test(text) ||
    text.startsWith("    ")
  )
    return undefined;
  const start = text.trimStart();
  if (singleLineBlock.test(start)) return undefined;
  if (!start || isExample(start)) return [];
  const trimmed = start.trimEnd();
  const skip = text.length - start.length;
  return [
    {
      prohibition: undefined,
      introducesList: false,
      heading: undefined,
      list: undefined,
      listItems: [],
      explicitListDepth: undefined,
      rowIndex: 0,
      line: trimmed,
      index: skip,
      source: {
        path: entry.source.path,
        line: entry.source.line,
        column: entry.source.column + skip,
      },
    },
  ];
}

export function analyzeClauses(
  entry: Entry,
  { prohibited = false, listedVerbs = false } = {},
): ClauseAnalysis {
  const clauses: Clause[] = [],
    abstentions: Abstention[] = [];
  let guarded = false,
    guardOwner: number | undefined,
    previousLine = -1;
  let continuedProhibition: ProseRow | undefined;
  const rows = fastSingleRow(entry) ?? Array.from(proseRows(entry, true));
  for (const [rowNumber, row] of rows.entries()) {
    if (continuedProhibition && ownedProse(continuedProhibition, row)) continue;
    continuedProhibition = undefined;
    const { index, source, heading, introducesList } = row;
    const line = row.code ?? row.line;
    const sentences = heading ? [] : Array.from(proseSentences(line));
    const { owners } = proseGuard(row, sentences);
    const opener = sentences.findIndex(
      ({ text, start, ambiguousBoundary }) =>
        /^(?:if |when |while |unless |else|otherwise).*[,:]$/i.test(
          text,
        ) ||
        (introducesList &&
          start + text.length === line.length &&
          (ambiguousBoundary || uncertainList(normalizeProse(text)))),
    );
    const owner = owners.at(-1);
    if (guardOwner !== undefined && !owners.includes(guardOwner)) {
      guarded = false;
      guardOwner = undefined;
    }
    if (heading) {
      if (guardOwner === undefined && (!guarded || owner === undefined)) {
        guarded = introducesList && uncertainList(normalizeProse(line));
        guardOwner = guarded ? owner : undefined;
      }
      continue;
    }
    if (
      guardOwner === undefined &&
      source.line > previousLine + 1 &&
      !marker.test(entry.text.slice(index - source.column + 1, index))
    )
      guarded = false;
    previousLine = source.line;
    const negative = prohibited || !!row.prohibition;
    const next = rows[rowNumber + 1];
    const wraps = !!row.prohibition && ownedProse(row, next) && !/[.!?;][*_]*$/.test(line);
    if (wraps) continuedProhibition = row;
    const tail = wraps && !ownedProse(row, rows[rowNumber + 2])
      ? prohibitedContinuation(row, next)
      : undefined;
    let sharedGuard = false;
    for (const [position, { text: sentence, start: sentenceStart, ambiguousBoundary }] of
      sentences.entries()) {
      if (!guarded && position === opener) {
        guarded = true;
        guardOwner = owner;
      }
      // A semicolon ends a sentence, yet "If X, do A; never do B" and "On X, do A; do B" may put
      // X on both halves.
      const follows: boolean = sharedGuard;
      const prose = normalizeProse(sentence);
      sharedGuard =
        (follows || startsWithGuard(prose) || leadingScope.test(prose)) && /;(?:\*\*)?$/.test(sentence);
      const parts =
        follows || guarded || ambiguousBoundary || sentence.includes("\uFFFC") ||
        (negative && sentences.length > 1) || (wraps && (!tail || tail.includes("\uFFFC")))
          ? undefined
          : tail
            ? commands(sentence + " " + tail, negative, listedVerbs)?.map((part) => ({ ...part, end: sentence.length }))
            : commands(sentence, negative, listedVerbs);
      for (const { start, end, result } of parts ?? [
        { start: 0, end: sentence.length, result: "ambiguous" as const },
      ]) {
        const offset = sentenceStart + start;
        const span = {
          id: entry.id + "@" + (index + offset),
          entryId: entry.id,
          source: { ...source, column: source.column + offset },
          endColumn: source.column + sentenceStart + end,
        };
        if (typeof result === "string") abstentions.push({ ...span, reason: result });
        else clauses.push({ ...span, ...result });
      }
    }
  }
  return { clauses, abstentions };
}
