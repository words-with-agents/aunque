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
}
export interface Abstention extends Span {
  reason: "ambiguous" | "question" | "dynamic" | "unsupported";
}
export interface ClauseAnalysis {
  clauses: Clause[];
  abstentions: Abstention[];
}

const modal: [Norm, RegExp][] = [
  [
    "needNot",
    /^(?:need not|no need to|needn't|(?:do not|don't) (?:need|have) to|no (?:hace falta|es necesario|necesitas|tienes que)|puedes no) /,
  ],
  [
    "mustNot",
    /^(?:asegúrate de no|must not|mustn't|do not|don't|never|no debes|no puedes|está prohibido|nunca|no) /,
  ],
  [
    "must",
    /^(?:asegúrate de|must always|must|have to|always|are required to|debes|tienes que|hay que|siempre) /,
  ],
  ["may", /^(?:may|can|are allowed to|puedes|se permite) /],
];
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
  imperative.set(yes, base);
  imperative.set(no, base);
}

const guard =
  /(?:^| )(except when|except if|unless|salvo que|salvo si|excepto si|a menos que|if|when|si|cuando) /;
function condition(word: string, value: string): ClauseCondition | undefined {
  const exception = !["if", "when", "si", "cuando"].includes(word);
  if (!value || guard.test(value) || /[,;:]|\b(?:and|or|y|o|not only|no solo)\b/.test(value))
    return;
  const expanded = value.replace(/\b(is|are|has|have|was|were)n['’]t\b/g, "$1 not");
  const atom = expanded.replace(/\b(?:no|not) /, "");
  if (!atom || /\b(?:no|not|never|nunca)\b|n['’]t\b/.test(atom)) return;
  return { atom, positive: (atom === expanded) !== exception, exception };
}

function parse(text: string): Omit<Clause, keyof Span> | Abstention["reason"] {
  if (/[¿?]/.test(text)) return "question";
  if (/\{\{|\$\{/.test(text)) return "dynamic";
  if (/\b(?:only if|s[oó]lo si|before|after|until|antes de|después de|hasta que)\b/.test(text))
    return "ambiguous";
  const conditions: ClauseCondition[] = [];

  let command = text
    .replace(/[.!;]$/, "")
    .replace(/^(?:vale|okay|ok), /, "")
    .replace(/^(?:please|por favor),? /, "")
    .replace(/,? (?:por favor|please)$/, "");
  const first = guard.exec(command);
  if (first?.index === 0) {
    const end = command.search(/[,:]/);
    if (end < 0) return "ambiguous";
    const term = condition(first[1], command.slice(first[0].length, end).trim());
    if (!term) return "ambiguous";
    conditions.push(term);
    command = command
      .slice(end + 1)
      .trim()
      .replace(/^(?:then|entonces) /, "");
  }
  const last = guard.exec(command);
  if (last) {
    const term = condition(last[1], command.slice(last.index + last[0].length));
    if (!term) return "ambiguous";
    conditions.push(term);
    command = command.slice(0, last.index).replace(/,$/, "");
  }
  command = command.replace(/^(?:please|por favor),? /, "").replace(/^(no )?quiero que /, "$1");
  const direct = command.replace(/^(?:you |tú )/, "");
  const rule = modal.find(([, pattern]) => pattern.test(direct));
  if (!rule && command !== direct) return "unsupported";
  if (rule?.[0] === "may" && /^(?:can|may) /.test(command)) return "ambiguous";
  const body = rule ? direct.replace(rule[1], "") : direct;
  const [verb, ...object] = body.split(" ");
  if (direct.startsWith("asegúrate de ") && !/(ar|er|ir)$/.test(verb)) return "unsupported";
  if (!rule && !verbs.has(verb) && !imperative.has(verb)) return "unsupported";
  if (
    direct.startsWith("no ") &&
    body === direct.slice(3) &&
    !imperative.has(verb) &&
    !/(ar|er|ir)$/.test(verb)
  )
    return "unsupported";
  if (!/^\p{L}+$/u.test(verb) || /^(?:not|no|never|nunca|only|solo|siempre|always)$/.test(verb))
    return "ambiguous";
  if (/[,;:]|\b(?:and|or|but|y|o|pero|except|excepto|salvo|otherwise)\b/.test(body))
    return "ambiguous";
  const action = [imperative.get(verb) ?? verb, ...object].join(" ");
  return { action, norm: rule?.[0] ?? "must", conditions };
}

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

export function* proseLines(entry: Entry) {
  const file = { path: entry.source.path, text: entry.text };
  let exampleDepth = 0,
    previous = 0,
    lineNumber = entry.source.line;
  let comment = false;
  for (const { line, index } of lines(file)) {
    if (comment || line.includes("<!--")) {
      if (line.includes("<!--") || line.includes("-->"))
        comment = line.lastIndexOf("<!--") > line.lastIndexOf("-->");
      continue;
    }
    const heading = /^ {0,3}(#{1,6})\s+(.+)/.exec(line);
    if (heading) {
      const depth = heading[1].length;
      if (!exampleDepth || depth <= exampleDepth)
        exampleDepth = example.test(heading[2]) ? depth : 0;
      continue;
    }
    if (exampleDepth || /^(?: {4}|\t|\s*[>|])/.test(line)) continue;
    const prefix = /^\s*(?:(?:[-+*]|\d+[.)])\s+)?/.exec(line)![0].length;
    const prose = line.slice(prefix);
    if (isExample(prose)) continue;

    lineNumber += entry.text.slice(previous, index).split("\n").length - 1;
    previous = index;
    // Keep source offsets intact even when skipping a complete quotation.
    const visible = prose.replace(/^(?:“[^”]*”|"[^"]*"|«[^»]*»|'[^']*'|`[^`]*`)\s+/, (s) =>
      " ".repeat(s.length),
    );
    if (/["“«`]|(?:^|\s)'[^']*'/.test(visible)) continue;
    const skip = visible.length - visible.trimStart().length;
    const column = prefix + skip + (lineNumber === entry.source.line ? entry.source.column : 1);
    if (visible.trim())
      yield {
        line: visible.trim(),
        index: index + prefix + skip,
        source: { path: entry.source.path, line: lineNumber, column },
      };
  }
}

export function analyzeClauses(entry: Entry): ClauseAnalysis {
  const clauses: Clause[] = [],
    abstentions: Abstention[] = [];
  let guarded = false,
    previousLine = -1;
  for (const { line, index, source } of proseLines(entry)) {
    if (source.line > previousLine + 1) guarded = false;
    previousLine = source.line;
    if (
      /^(?:if |when |si |cuando |unless |else|otherwise|en otro caso|de lo contrario).*[,:]$/i.test(
        line,
      )
    )
      guarded = true;
    for (const { text: sentence, start } of proseSentences(line)) {
      const offset = index + start;
      const span = {
        id: entry.id + "@" + offset,
        entryId: entry.id,
        source: { ...source, column: source.column + start },
        endColumn: source.column + start + sentence.length,
      };
      const text = sentence
        .normalize()
        .toLowerCase()
        .replace(/\*\*/g, "")
        .replace(/\s+/g, " ")
        .trim();
      const result = guarded ? "ambiguous" : parse(text);
      if (typeof result === "string") abstentions.push({ ...span, reason: result });
      else clauses.push({ ...span, ...result });
    }
  }
  return { clauses, abstentions };
}
