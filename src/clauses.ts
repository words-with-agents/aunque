import { englishVerbs } from "./english-verbs.ts";
import { englishModal, englishObject, modal, modalCue, politePrefix, uncertainList } from "./modal.ts";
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

const verbs = new Set(englishVerbs);
const imperative = new Map<string, string>();
const subjunctive = new Map<string, string>();
for (const row of [
  "abrir abre abras",
  "actualizar actualiza actualices",
  "adivinar adivina adivines",
  "analizar analiza analices",
  "anotar anota anotes",
  "aplicar aplica apliques",
  "avisar avisa avises",
  "buscar busca busques",
  "añadir añade añadas",
  "aprobar aprueba apruebes",
  "borrar borra borres",
  "cambiar cambia cambies",
  "cerrar cierra cierres",
  "comprobar comprueba compruebes",
  "confirmar confirma confirmes",
  "corregir corrige corrijas",
  "crear crea crees",
  "decir di digas",
  "dejar deja dejes",
  "descalificar descalifica descalifiques",
  "documentar documenta documentes",
  "explicar explica expliques",
  "generar genera generes",
  "implementar implementa implementes",
  "inventar inventa inventes",
  "investigar investiga investigues",
  "lanzar lanza lances",
  "mover mueve muevas",
  "desplegar despliega despliegues",
  "editar edita edites",
  "ejecutar ejecuta ejecutes",
  "eliminar elimina elimines",
  "enumerar enumera enumeres",
  "enviar envía envíes",
  "escribir escribe escribas",
  "esperar espera esperes",
  "fusionar fusiona fusiones",
  "guardar guarda guardes",
  "hacer haz hagas",
  "incluir incluye incluyas",
  "instalar instala instales",
  "leer lee leas",
  "mencionar menciona menciones",
  "mostrar muestra muestres",
  "omitir omite omitas",
  "pedir pide pidas",
  "preguntar pregunta preguntes",
  "priorizar prioriza priorices",
  "probar prueba pruebes",
  "publicar publica publiques",
  "responder responde respondas",
  "revisar revisa revises",
  "subir sube subas",
  "tocar toca toques",
  "trabajar trabaja trabajes",
  "traducir traduce traduzcas",
  "usar usa uses",
  "utilizar utiliza utilices",
  "verificar verifica verifiques",
]) {
  const [base, yes, no] = row.split(" ");
  verbs.add(base);
  imperative.set(yes, base);
  subjunctive.set(no, base);
}

export function isActionVerb(word: string) {
  const lower = word.toLowerCase();
  return verbs.has(lower) || imperative.has(lower) || subjunctive.has(lower);
}

const guard =
  /(?:^| )(except when|except if|unless|without|sin|salvo que|salvo si|excepto si|a menos que|if|when|(?<!\ba (?:little |short |long |good )?)while|si|cuando|mientras) /i;
export const conditionalSeparator = /^(?:then|entonces)(?: |$)/i;
const unsupportedQualifier =
  /(?<![\p{L}\p{M}])(?:only (?:if|when|while)|(?:s[oó]lo|solamente|[uú]nicamente) (?:si|cuando|mientras)|before|after|until|antes de|después de|hasta que|luego)\b/iu;
export function startsWithGuard(text: string) {
  return guard.exec(text)?.index === 0;
}

function condition(word: string, value: string): ClauseCondition | undefined {
  const exception = !["if", "when", "while", "si", "cuando", "mientras"].includes(
    word.toLowerCase(),
  );
  if (
    !value ||
    guard.test(value) ||
    /[,;:]|\b(?:and|or|y|o|ni|nor|not only|no solo)\b/i.test(value)
  )
    return;
  const expanded = value.replace(/\b(is|are|has|have|was|were)n['’]t\b/gi, "$1 not");
  const atom = expanded.replace(/\b(?:no|not) /i, "");
  if (!atom || /\b(?:no|not|never|nunca)\b|n['’]t\b/i.test(atom)) return;
  return { atom, positive: (atom === expanded) !== exception, exception };
}

export function headerCondition(title: string) {
  const match = guard.exec(title);
  if (
    !match ||
    match.index ||
    /^(?:without|sin)$/i.test(match[1]) ||
    /[?¿\uFFFC]|\{\{|\$\{/.test(title) ||
    unsupportedQualifier.test(title)
  )
    return;
  return condition(match[1], title.slice(match[0].length).replace(/[,:]$/, "").trim());
}

const spanishObject = /^(?:el|la|los|las|un|una|unos|unas) \S/i;
const assistedVerbs = new Map<string, [canonical: string, bareObject?: RegExp]>([
  ["annotate", ["annotate", /^(?:(?:a|an|the|this|that|these|those|your) \S|section [\p{L}\d]+$)/iu]],
  ["anotar", ["anotar", spanishObject]],
  ["anota", ["anotar", spanishObject]],
  ["anotes", ["anotar"]],
  ["cap", ["cap", englishObject]],
  ["explain", ["explain", englishObject]],
  ["flag", ["flag", englishObject]],
  ["mark", ["mark", englishObject]],
  ["stay", ["stay", /^silent(?: on \S.*)?$/i]],
]);

export function parseAssistedAction(text: string, explicit: boolean, spanishNegative: boolean) {
  const parsed = parse(text, explicit ? "explicit" : "bare", spanishNegative);
  if (typeof parsed !== "string") return parsed;
}

function parse(
  text: string,
  assisted?: "bare" | "explicit",
  spanishNegative = false,
  englishOnly = false,
): Omit<Clause, keyof Span> | Abstention["reason"] {
  if (/[¿?]/.test(text)) return "question";
  if (/\{\{|\$\{/.test(text)) return "dynamic";
  if (unsupportedQualifier.test(text)) return "ambiguous";
  const conditions: ClauseCondition[] = [];

  if (englishOnly && /^(?:vale, |por favor)/i.test(text)) return "unsupported";
  let command = text
    .replace(/[.!;]$/, "")
    .replace(/^(?:vale|okay|ok), /i, "")
    .replace(politePrefix, "")
    .replace(/,? (?:por favor|please)$/i, "");
  const first = guard.exec(command);
  const absence = /^(?:without|sin)$/i;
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
  if (englishOnly && /^(?:por favor|tú |(?:no )?quiero que )/i.test(command)) return "unsupported";
  command = command.replace(politePrefix, "");
  const request = /^(no )?quiero que /i;
  const requested = request.test(command);
  command = command.replace(request, "$1");
  const direct = command.replace(/^(?:you |tú )/i, "");
  const rule = (englishOnly ? englishModal : modal).find(([, pattern]) => pattern.test(direct));
  if (last && absence.test(last[1]) && rule?.[0] !== "mustNot") return "ambiguous";
  if (!rule && command !== direct) return "unsupported";
  if (rule?.[0] === "may" && (/^(?:can|may) /i.test(command) || /^can /i.test(direct)))
    return "ambiguous";
  const body = rule ? direct.replace(rule[1], "") : direct;
  const [head, ...object] = body.split(" ");
  const verb = head.toLowerCase();
  if (englishOnly && !englishVerbs.has(verb)) return "unsupported";
  if (/^asegúrate de /i.test(direct) && !/(ar|er|ir)$/.test(verb)) return "unsupported";
  const forms = requested || spanishNegative || /^(?:no|nunca) /i.test(direct) ? subjunctive : imperative;
  if (
    /^no /i.test(direct) &&
    body === direct.slice(3) &&
    !forms.has(verb) &&
    !/(ar|er|ir)$/.test(verb)
  )
    return "unsupported";
  if (!/^\p{L}+$/u.test(verb) || /^(?:not|no|never|nunca|only|solo|siempre|always)$/.test(verb))
    return "ambiguous";
  const assistedVerb = assisted ? assistedVerbs.get(verb) : undefined;
  if (
    !verbs.has(verb) &&
    !forms.has(verb) &&
    (!assistedVerb || (assisted === "bare" && !assistedVerb[1]?.test(object.join(" "))))
  )
    return "unsupported";
  if (rule?.[0] === "mustNot" && /^(?:avoid|dejar de|dejes de) /i.test(body)) return "ambiguous";
  if (
    !rule &&
    /\b(?:is|are|has|was|were|failed|succeeded|requires|es|son|requiere|está|están|falló)(?!\p{L})/iu.test(
      body,
    )
  )
    return "unsupported";
  if (/[,;:]|(?<![\p{L}\p{M}])(?:and|or|but|y|o|pero|except|excepto|salvo|otherwise)(?![\p{L}\p{M}])/iu.test(body))
    return "ambiguous";
  const action = [forms.get(verb) ?? assistedVerb?.[0] ?? verb, ...object].join(" ");
  const frequency = rule?.[2];
  return { action, norm: rule?.[0] ?? "must", conditions, ...(frequency && { frequency }) };
}

export const restriction =
  /(?<![\p{L}\p{M}])(?:if|when|while|si|cuando|mientras|unless|except|salvo|excepto|sin|without|only|s[oó]lo|solamente|[uú]nicamente|no|not|never|nunca|always|siempre|cannot|must|may|debes|puedes|before|after|until|antes de|después de|hasta que|or|o|and|y|but|pero|nor|ni|neither|then|entonces|luego|a menos que)(?![\p{L}\p{M}])|\se\s|n['’]t\b|[,;:!?¿]/iu;
export const quantified = /(?<![\p{L}\p{M}])(?:for (?:each|every)|(?:para|por) cada) /iu;
const prerequisiteBoundary =
  /\b(?:nobody|nothing|none|nowhere|else|otherwise|provided|whenever|once|please|this|that|these|those|assuming|(?:as|so) long as|on condition|subject to|contingent (?:on|upon)|in case)\b/i;

// A necessary condition rules out the action when absent. It grants no permission.
export function parsePrerequisite(sentence: string) {
  const text = sentence.replace(/\s+/g, " ").replace(/[.!;]$/, "");
  const [command, marker, atom, extra] = text.split(/ (only if|(?:s[oó]lo|solamente|[uú]nicamente) si) /i);
  const spanish = / si$/i.test(marker);
  const commands = spanish ? imperative : englishVerbs;
  if (!atom || extra !== undefined || !commands.has(command.split(" ", 1)[0].toLowerCase()))
    return;
  for (const part of [command, atom])
    if (
      !/^[\p{L}0-9]+(?: [\p{L}0-9]+)*$/u.test(part) ||
      (spanish && /\b(?:nadie|nunca|nada|ninguna?|tampoco|excepto|salvo|entonces|siempre que|a menos que)\b/i.test(part)) ||
      prerequisiteBoundary.test(part) ||
      restriction.test(part) ||
      quantified.test(part)
    )
      return;
  const parsed = parse(command);
  if (typeof parsed === "string" || parsed.norm !== "must" || parsed.conditions.length) return;
  return {
    action: parsed.action,
    norm: "mustNot" as const,
    conditions: [{ atom, positive: false, exception: false }],
  };
}

const marker = /^\s*(?:[-+*•]|\d+[.)])\s+(?:\[ \]\s+)?/;
const checked = /^\[x\] /i;

export function checkedListItem(line: string) {
  const list = marker.exec(line);
  return !!list && checked.test(line.slice(list[0].length));
}
const example = /^(?:examples?|ejemplos?|for example|por ejemplo|e\.g\.)(?:\s|[,:.]|$)/i;
export function isExample(text: string) {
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
  const earlier = normalize(before);
  if (startsWithGuard(earlier) && !/[,:]/.test(earlier)) return "join";
  const phrase = normalize(next[1]);
  const cue = modalCue(phrase);
  if (modal.some(([, pattern]) => pattern.test(cue)) || startsWithGuard(cue)) return "split";
  const verb = /^(\p{L}+)(?=[\s.!?;:]|$)/u.exec(cue);
  if (!verb || !isActionVerb(verb[1])) return "join";
  const rest = cue.slice(verb[0].length).trim().replace(/[.!?;]$/, "");
  if (
    politePrefix.test(phrase) ||
    /^(?:(?:the|a|an|this|that|these|those|el|la|los|las|un|una|unos|unas) |(?:it|them)$)/i.test(rest)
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
  index: number;
  source: Location;
}

export const unsupportedScope =
  /(?<![\p{L}\p{M}])(?:only\s+(?:if|when|while|after|before)|(?:s[oó]lo|solamente|[uú]nicamente)\s+(?:si|cuando|mientras|después de|antes de)|for (?:each|every)|(?:para|por) cada)\b/iu;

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
  const title = normalize(intro?.text ?? line);
  const unsupported =
    unsupportedScope.test(title) ||
    /^(?:before|after|until|antes de|después de|hasta que) /i.test(title);
  const guarded =
    (introducesList && (ambiguous || uncertainList(title))) ||
    ((!!heading || ((introducesList || sentences.length === 1) && /[,:]$/.test(title))) &&
      (unsupported ||
        (startsWithGuard(title) && !(heading && /^when to /i.test(title))) ||
        /^(?:else|otherwise|en otro caso|de lo contrario)\b/i.test(title)));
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
    lineNumber += entry.text.slice(previous, index).split("\n").length - 1;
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
    let visible = prose.replace(
      /“[^”]*”|«[^»]*»|‘(?:[^’]|(?<=[\p{L}\p{M}\p{N}])’(?=[\p{L}\p{M}\p{N}]))*’|"(?:\\.|[^"\\])*"|(?<!\S)'(?:\\.|[^'\\]|(?<=[\p{L}\p{M}\p{N}])'(?=[\p{L}\p{M}\p{N}]))*'(?![\p{L}\p{M}\p{N}])|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/gu,
      (quote: string, _ticks: string | undefined, offset: number) => {
        const standalone =
          !offset &&
          (quote.length === prose.length ||
            (/[.!?].$/.test(quote) && /\s/.test(prose[quote.length])));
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
    const skip = visible.length - visible.trimStart().length;
    if (heading || visible.trim())
      yield {
        prohibition: list && owner === index ? prohibition?.source : undefined,
        introducesList:
          /(?::|\bthe following|\blo siguiente)(?:\*\*)?$/i.test(visible.trim()) &&
          marker.test(entry.text.slice(index + line.length + 1)),
        heading,
        list,
        listItems,
        explicitListDepth,
        rowIndex: index,
        line: visible.trim(),
        index: index + prefix + skip,
        source: { path: entry.source.path, line: lineNumber, column: column + prefix + skip },
      };
  }
}

export function* proseLines(entry: Entry) {
  for (const { heading, line, index, source } of proseRows(entry))
    if (!heading) yield { line, index, source };
}

function normalize(text: string) {
  return text.normalize().replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
}

function ownedProse(row: ProseRow, next?: ProseRow) {
  return !!next && !next.heading && !next.list && next.listItems.at(-1) === row.rowIndex;
}

export function prohibitedContinuation(row: ProseRow, next: ProseRow) {
  if (!ownedProse(row, next) || next.source.line !== row.source.line + 1) return;
  const sentences = Array.from(proseSentences(next.line));
  if (sentences.length !== 1 || sentences[0].ambiguousBoundary) return;
  if (startsWithGuard(normalize(next.line))) return next.line;
}

// Split only whole directives. A shared object, trailing guard or shared
// negative leaves the scope uncertain, so keep one abstention for the sentence.
function commands(sentence: string, prohibited: boolean, englishOnly: boolean) {
  if (prohibited) {
    const text = normalize(sentence);
    if (!englishVerbs.has(text.split(/[ .!;]/, 1)[0].toLowerCase())) return;
    return [{ start: 0, end: sentence.length, result: parse("Do not " + text) }];
  }
  const parts: { start: number; end: number; result: ReturnType<typeof parse> }[] = [];
  let start = 0;
  function append(end: number) {
    const raw = sentence.slice(start, end);
    parts.push({
      start: start + (raw.startsWith("**") ? 2 : 0),
      end,
      result: parse(normalize(raw), undefined, false, englishOnly),
    });
  }
  for (const join of sentence.matchAll(/,?\s+(?:and|y|e)\s+/giu)) {
    append(join.index);
    start = join.index + join[0].length;
  }
  append(sentence.length);
  if (parts.length === 1) return parts;
  const first = parts[0].result;
  if (
    typeof first === "string" ||
    first.norm !== "must" ||
    first.conditions.length > 1 ||
    (first.conditions.length && guard.exec(normalize(sentence))?.index !== 0)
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

export function analyzeClauses(entry: Entry, { prohibited = false, englishOnly = false } = {}): ClauseAnalysis {
  const clauses: Clause[] = [],
    abstentions: Abstention[] = [];
  let guarded = false,
    guardOwner: number | undefined,
    previousLine = -1;
  let continuedProhibition: ProseRow | undefined;
  const rows = Array.from(proseRows(entry, true));
  for (const [rowNumber, row] of rows.entries()) {
    if (continuedProhibition && ownedProse(continuedProhibition, row)) continue;
    continuedProhibition = undefined;
    const { line, index, source, heading, introducesList } = row;
    const sentences = heading ? [] : Array.from(proseSentences(line));
    const { owners } = proseGuard(row, sentences);
    const opener = sentences.findIndex(
      ({ text, start, ambiguousBoundary }) =>
        /^(?:if |when |while |si |cuando |mientras |unless |else|otherwise|en otro caso|de lo contrario).*[,:]$/i.test(
          text,
        ) ||
        (introducesList &&
          start + text.length === line.length &&
          (ambiguousBoundary || uncertainList(normalize(text)))),
    );
    const owner = owners.at(-1);
    if (guardOwner !== undefined && !owners.includes(guardOwner)) {
      guarded = false;
      guardOwner = undefined;
    }
    if (heading) {
      if (guardOwner === undefined && (!guarded || owner === undefined)) {
        guarded = introducesList && uncertainList(normalize(line));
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
    for (const [position, { text: sentence, start: sentenceStart, ambiguousBoundary }] of
      sentences.entries()) {
      if (!guarded && position === opener) {
        guarded = true;
        guardOwner = owner;
      }
      const parts =
        guarded || ambiguousBoundary || sentence.includes("\uFFFC") ||
        (negative && sentences.length > 1) || (wraps && (!tail || tail.includes("\uFFFC")))
          ? undefined
          : tail
            ? commands(sentence + " " + tail, negative, englishOnly)?.map((part) => ({ ...part, end: sentence.length }))
            : commands(sentence, negative, englishOnly);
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
