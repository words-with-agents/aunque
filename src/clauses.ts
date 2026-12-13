import { modal } from "./modal.ts";
import type { Entry, Location } from "./catalog.ts";
import type { Norm } from "./logic.ts";
import { lines } from "./markdown.ts";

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

const verbs = new Set(
  "add apply approve ask avoid build call change check close confirm create delete deploy edit ensure fetch follow get include install keep leave list load make merge omit open post print publish push read remove reply report request return review run save scan send show skip start stop test update use verify wait write".split(
    " ",
  ),
);
const imperative = new Map<string, string>();
for (const row of [
  "abrir abre abras",
  "actualizar actualiza actualices",
  "analizar analiza analices",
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
  "crear crea crees",
  "decir di digas",
  "dejar deja dejes",
  "documentar documenta documentes",
  "explicar explica expliques",
  "generar genera generes",
  "implementar implementa implementes",
  "investigar investiga investigues",
  "lanzar lanza lances",
  "mover mueve muevas",
  "desplegar despliega despliegues",
  "editar edita edites",
  "ejecutar ejecuta ejecutes",
  "eliminar elimina elimines",
  "enviar envía envíes",
  "escribir escribe escribas",
  "esperar espera esperes",
  "fusionar fusiona fusiones",
  "guardar guarda guardes",
  "hacer haz hagas",
  "incluir incluye incluyas",
  "instalar instala instales",
  "leer lee leas",
  "mostrar muestra muestres",
  "omitir omite omitas",
  "pedir pide pidas",
  "preguntar pregunta preguntes",
  "probar prueba pruebes",
  "publicar publica publiques",
  "responder responde respondas",
  "revisar revisa revises",
  "subir sube subas",
  "tocar toca toques",
  "trabajar trabaja trabajes",
  "usar usa uses",
  "utilizar utiliza utilices",
  "verificar verifica verifiques",
]) {
  const [base, yes, no] = row.split(" ");
  verbs.add(base);
  imperative.set(yes, base);
  imperative.set(no, base);
}

export function isActionVerb(word: string) {
  const lower = word.toLowerCase();
  return verbs.has(lower) || imperative.has(lower);
}

const guard =
  /(?:^| )(except when|except if|unless|without|sin|salvo que|salvo si|excepto si|a menos que|if|when|while|si|cuando|mientras) /i;
export const conditionalSeparator = /^(?:then|entonces)(?: |$)/i;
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
    /[?¿\uFFFC]|\{\{|\$\{/.test(title)
  )
    return;
  return condition(match[1], title.slice(match[0].length).replace(/[,:]$/, "").trim());
}

function parse(text: string): Omit<Clause, keyof Span> | Abstention["reason"] {
  if (/[¿?]/.test(text)) return "question";
  if (/\{\{|\$\{/.test(text)) return "dynamic";
  if (
    /\b(?:only (?:if|when|while)|s[oó]lo (?:si|cuando|mientras)|before|after|until|antes de|después de|hasta que|luego)\b/i.test(
      text,
    )
  )
    return "ambiguous";
  const conditions: ClauseCondition[] = [];

  let command = text
    .replace(/[.!;]$/, "")
    .replace(/^(?:vale|okay|ok), /i, "")
    .replace(/^(?:please|por favor),? /i, "")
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
  command = command.replace(/^(?:please|por favor),? /i, "").replace(/^(no )?quiero que /i, "$1");
  const direct = command.replace(/^(?:you |tú )/i, "");
  const rule = modal.find(([, pattern]) => pattern.test(direct));
  if (last && absence.test(last[1]) && rule?.[0] !== "mustNot") return "ambiguous";
  if (!rule && command !== direct) return "unsupported";
  if (rule?.[0] === "may" && (/^(?:can|may) /i.test(command) || /^can /i.test(direct)))
    return "ambiguous";
  const body = rule ? direct.replace(rule[1], "") : direct;
  const [head, ...object] = body.split(" ");
  const verb = head.toLowerCase();
  if (/^asegúrate de /i.test(direct) && !/(ar|er|ir)$/.test(verb)) return "unsupported";
  if (
    /^no /i.test(direct) &&
    body === direct.slice(3) &&
    !imperative.has(verb) &&
    !/(ar|er|ir)$/.test(verb)
  )
    return "unsupported";
  if (!/^\p{L}+$/u.test(verb) || /^(?:not|no|never|nunca|only|solo|siempre|always)$/.test(verb))
    return "ambiguous";
  if (!isActionVerb(verb)) return "unsupported";
  if (rule?.[0] === "mustNot" && /^(?:avoid|dejar de|dejes de) /i.test(body)) return "ambiguous";
  if (
    !rule &&
    /\b(?:is|are|has|was|were|failed|succeeded|requires|es|son|requiere|está|están|falló)(?!\p{L})/iu.test(
      body,
    )
  )
    return "unsupported";
  if (/[,;:]|\b(?:and|or|but|y|o|pero|except|excepto|salvo|otherwise)\b/i.test(body))
    return "ambiguous";
  const action = [imperative.get(verb) ?? verb, ...object].join(" ");
  const frequency = rule?.[2];
  return { action, norm: rule?.[0] ?? "must", conditions, ...(frequency && { frequency }) };
}

const marker = /^\s*(?:[-+*•]|\d+[.)])\s+(?:\[ \]\s+)?/;
const example = /^(?:examples?|ejemplos?|for example|por ejemplo|e\.g\.)(?:\s|[,:.]|$)/i;
function isExample(text: string) {
  return example.test(text.replace(/\*\*/g, "").replace(/\s+/g, " ").trim());
}

export function* proseSentences(line: string) {
  for (const match of line.matchAll(/\S.*?(?:[.!?;](?:\*\*)?(?=\s|$)|$)/gu)) {
    const opening = match[0].startsWith("**") ? 2 : 0;
    const text = match[0].slice(opening);
    if (isExample(text)) break;
    yield { text, start: match.index + opening };
  }
}

export interface ProseRow {
  indent: number;
  introducesList: boolean;
  heading?: string;
  list?: string;
  line: string;
  index: number;
  source: Location;
}

export function* proseRows(entry: Entry, includeIndented = false): Generator<ProseRow> {
  const file = { path: entry.source.path, text: entry.text };
  let exampleDepth = 0,
    previous = 0,
    lineNumber = entry.source.line;
  let comment = false;
  for (const { line, index } of lines(file)) {
    const heading = !comment && /^ {0,3}(#{1,6})\s+([^\n]+)/.exec(line);
    if (comment || line.includes("<!--")) {
      if (line.includes("<!--") || line.includes("-->"))
        comment = line.lastIndexOf("<!--") > line.lastIndexOf("-->");
      if (!heading) continue;
    }
    if (heading) {
      const depth = heading[1].length;
      if (!exampleDepth || depth <= exampleDepth)
        exampleDepth = example.test(heading[2]) ? depth : 0;
    }
    if (exampleDepth || /^\s*[>|]/.test(line) || (!includeIndented && /^(?: {4}|\t)/.test(line)))
      continue;
    const list = marker.exec(line)?.[0];
    const prefix = heading
      ? line.length - heading[2].length
      : (list?.length ?? line.length - line.trimStart().length);
    const prose = heading
      ? heading[2]
          .replace(/<!--[^\n]*/, (tail, offset) =>
            !offset || /-->\s*\S/.test(tail) ? "\uFFFC".repeat(tail.length) : "",
          )
          .replace(/\s+#+\s*$/, "")
      : line.slice(prefix);
    if (!heading && (/^\[x\] /i.test(prose) || isExample(prose))) continue;

    lineNumber += entry.text.slice(previous, index).split("\n").length - 1;
    previous = index;
    // Mask embedded examples without exposing their sentence boundaries or shifting UTF-16 offsets.
    let visible = prose.replace(
      /“[^”]*”|«[^»]*»|‘[^’]*’|"[^"]*"|(?<!\S)'[^']*'(?=\W|$)|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g,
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
      if (!heading) continue;
      visible = visible.slice(0, unclosed) + "\uFFFC".repeat(visible.length - unclosed);
    }
    const skip = visible.length - visible.trimStart().length;
    const column = prefix + skip + (lineNumber === entry.source.line ? entry.source.column : 1);
    if (visible.trim())
      yield {
        indent: line.search(/\S/),
        introducesList:
          /(?::|\bthe following|\blo siguiente)(?:\*\*)?$/i.test(visible.trim()) &&
          marker.test(entry.text.slice(index + line.length + 1)),
        heading: heading ? heading[1] : undefined,
        list,
        line: visible.trim(),
        index: index + prefix + skip,
        source: { path: entry.source.path, line: lineNumber, column },
      };
  }
}

export function* proseLines(entry: Entry, includeIndented = false) {
  for (const { heading, line, index, source } of proseRows(entry, includeIndented))
    if (!heading) yield { line, index, source };
}

function normalize(text: string) {
  return text.normalize().replace(/\*\*/g, "").replace(/\s+/g, " ").trim();
}

// Split only whole directives. A shared object, trailing guard or shared
// negative leaves the scope uncertain, so keep one abstention for the sentence.
function commands(sentence: string) {
  const parts: { start: number; end: number; result: ReturnType<typeof parse> }[] = [];
  let start = 0;
  function append(end: number) {
    const raw = sentence.slice(start, end);
    parts.push({
      start: start + (raw.startsWith("**") ? 2 : 0),
      end,
      result: parse(normalize(raw)),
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

export function analyzeClauses(entry: Entry): ClauseAnalysis {
  const clauses: Clause[] = [],
    abstentions: Abstention[] = [];
  let guarded = false,
    previousLine = -1;
  for (const { line, index, source } of proseLines(entry)) {
    if (
      source.line > previousLine + 1 &&
      !marker.test(entry.text.slice(index - source.column + 1, index))
    )
      guarded = false;
    previousLine = source.line;
    if (
      /^(?:if |when |while |si |cuando |mientras |unless |else|otherwise|en otro caso|de lo contrario).*[,:]$/i.test(
        line,
      )
    )
      guarded = true;
    for (const { text: sentence, start: sentenceStart } of proseSentences(line)) {
      const parts = guarded || sentence.includes("\uFFFC") ? undefined : commands(sentence);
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
