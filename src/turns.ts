import {
  analyzeClauses,
  isActionVerb,
  proseLines,
  type Clause,
  type Abstention,
} from "./clauses.ts";
import type { Entry } from "./catalog.ts";

export interface Turn {
  thread: string;
  role: string;
  text: string;
  createdBy?: string;
  creationSource?: string;
}

const cues = {
  request:
    /\b(?:(?:can|could|will|would) you|please|i(?: would like| want) you to|por favor|(?<!no\s+)quiero que|me gustar[ií]a que|te pido que|podr[ií]as|puedes(?=[^.!;]*\?))\b/i,
  idea: /\b(?:i wonder|maybe|perhaps|i(?: am|['’]m) not sure|what if|no (?:estoy seguro|s[eé] si)|a lo mejor|tal vez|quiz[aá]s?|estoy pensando)\b/i,
  correction:
    /\b(?:actually(?=,)|i meant|instead of|forget that|i changed my mind|scratch that|me arrepiento|quise decir|quer[ií]a decir|mejor dicho|en vez de|olvida (?:eso|lo anterior)|cambi[eé] de opini[oó]n)\b/i,
  constraint:
    /\b(?:never|only|must|do not|don['’]t|cannot|can['’]t|without|avoid|nunca|solo|sin|evita|debes|tienes que|no (?:puedes|debes|quiero que|[a-záéíóúñ]+(?:es|as)))\b/i,
  condition: /\b(?:if|unless|when|except|si|cuando|salvo|a menos que|excepto)\b/i,
  permission:
    /^(?:you (?:may|are allowed to)|feel free to|puedes|te permito|tienes permiso para)\s+(\p{L}+)/iu,
  order: /\b(?:first|then|before|after|until|primero|despu[eé]s|antes de|luego|hasta que)\b/i,
  verification:
    /\b(?:verify|test|tests|check|measure|validate|evidence|pruebas?|verifica|comprueba|evidencia|mide|valida)\b/i,
  reference:
    /\b(?:same as before|as before|do that|do the same|the previous one|haz lo mismo|lo mismo que antes|como antes|lo de antes|lo anterior|haz eso)\b/i,
};

const timing =
  /\b(?:first|then|before|after|until|tomorrow|today|within \d+|at \d|by (?:\d|noon|midnight|tomorrow|monday|tuesday|wednesday|thursday|friday|saturday|sunday|the end)|primero|después|antes de|luego|hasta|mañana|hoy|a las? \d|en \d+ (?:minutos?|horas?|días?))(?=\W|\d|$)/i;
const example = /\b(?:examples?|ejemplos?)\b|\be\.g\./i;
const limit =
  /\b(?:always|never|only|must|do not|don['’]t|cannot|can['’]t|without|avoid|siempre|nunca|s[oó]lo|sin|evita|debes|tienes que|no)\b/i;

function directive(text: string) {
  const body = text.replace(
    /^(?:(?:please|por favor|primero|first|then|luego|entonces|only|s[oó]lo|always|siempre|quiero que),?\s+)+/i,
    "",
  );
  if (
    /^(?:(?:you )?(?:must|mustn't|have to|do not|don't|never|cannot|can't)|(?:no )?(?:debes|puedes|tienes que)|nunca|evita|asegúrate de|está prohibido)\s+/i.test(
      body,
    )
  )
    return true;
  const verb = /^(?:no\s+)?(\p{L}+)/iu.exec(body)?.[1];
  return (
    !!verb &&
    isActionVerb(verb) &&
    !/^\p{L}+\s+(?:is|are|has|was|were|failed|succeeded|requires|es|son|requiere|está|están|falló)(?!\p{L})/iu.test(
      body,
    )
  );
}

export interface ReviewCue {
  kind: "constraint" | "guard" | "timing" | "compound";
  offset: number;
}

// One candidate per kind. Keep UTF-16 offsets relative to the original sentence.
export function reviewCues(text: string): ReviewCue[] {
  const sentence = text.replaceAll("**", "  ");
  const body = sentence.trimStart();
  if (
    example.test(body) ||
    /[¿?]|\b(?:might|podr[ií]a|a ver si|must have|must be)\b/i.test(body) ||
    cues.idea.test(body)
  )
    return [];
  const guard = cues.condition.exec(sentence);
  const time = timing.exec(sentence);
  const leading =
    guard?.index === sentence.length - body.length || time?.index === sentence.length - body.length;
  const prefix = leading ? /^[^,]*?(?:,\s*|:\s+)/.exec(body)?.[0] : undefined;
  const command = prefix ? body.slice(prefix.length) : body;
  if (!directive(command)) return [];
  const result: ReviewCue[] = [];
  const constraint = limit.exec(command);
  if (constraint)
    result.push({
      kind: "constraint",
      offset: sentence.length - command.length + constraint.index,
    });
  if (guard) result.push({ kind: "guard", offset: guard.index });
  if (time) result.push({ kind: "timing", offset: time.index });
  for (const join of command.matchAll(/\b(?:and|or|y|e|o|then|luego)\s+/gi)) {
    if (!join.index || !directive(command.slice(join.index + join[0].length))) continue;
    result.push({ kind: "compound", offset: sentence.length - command.length + join.index });
    break;
  }
  return result;
}

const guidance = {
  constraint: "State the restriction separately and name the action it limits.",
  guard: "Name the action and specify when the condition or exception applies.",
  timing: "State the order or deadline for each action explicitly.",
  compound: "Separate the actions and repeat any shared conditions.",
};

export function reviewQueue<T extends { file: number } | { turn: number }>() {
  type Item = {
    kind: ReviewCue["kind"];
    source: T & { line: number; column: number };
    message: string;
  };
  const max = 20;
  const counts = { constraint: 0, guard: 0, timing: 0, compound: 0 };
  const items: Record<ReviewCue["kind"], Item[]> = {
    constraint: [],
    guard: [],
    timing: [],
    compound: [],
  };
  let total = 0;
  function add(subject: T, entry: Entry, abstentions: Abstention[]) {
    if (!abstentions.length) return;
    const lines = entry.text.split("\n");
    for (const { source, endColumn, reason } of abstentions) {
      if (reason === "question" || reason === "dynamic") continue;
      const row = source.line - entry.source.line;
      const base = row ? 1 : entry.source.column;
      const sentence = lines[row].slice(source.column - base, endColumn - base);
      for (const { kind, offset } of reviewCues(sentence)) {
        counts[kind]++;
        total++;
        if (items[kind].length < max)
          items[kind].push({
            kind,
            source: { ...subject, line: source.line, column: source.column + offset },
            message: guidance[kind],
          });
      }
    }
  }
  return {
    add,
    report: () => ({ total, counts, items: Object.values(items).flat().slice(0, max) }),
  };
}

interface Position {
  turn: number;
  line: number;
  column: number;
}

export interface TurnSignal extends Position {
  kind: keyof typeof cues;
}

const advice = {
  "turn.reference": "Name the earlier task or include the missing context.",
  "turn.revision": "State which earlier instructions still apply after the correction.",
  "turn.permission": "Check the change in authority for the same action and conditions.",
};

export interface TurnDiagnostic extends Position {
  code: keyof typeof advice;
  severity: "warning";
  message: string;
  previous?: number;
}

function humanText(input: Turn) {
  if (input.role !== "user" || !input.thread.trim()) return "";
  if (input.createdBy !== undefined && input.createdBy !== "user") return "";
  if (input.creationSource !== undefined && !["web", "mobile"].includes(input.creationSource))
    return "";
  if (/^\s*(?:\[T3 Code:|Delegated task\b|# AGENTS\.md instructions)/i.test(input.text)) return "";
  return input.text.split(
    /^[ \t]*<(?:skill|environment_context|turn_aborted|system-reminder)\b/im,
    1,
  )[0];
}

function findCues(entry: Entry, turn: number) {
  const found = new Map<TurnSignal["kind"], TurnSignal>();
  for (const { line, source, index } of proseLines(entry)) {
    for (const sentence of line.matchAll(/\S.*?(?:[.!?;](?=\s|$)|$)/gu)) {
      const phrase = sentence[0];
      if (/^(?:for example|por ejemplo|examples?|ejemplos?)\b/i.test(phrase)) break;
      for (const kind of Object.keys(cues) as TurnSignal["kind"][]) {
        if (found.has(kind)) continue;
        const match = cues[kind].exec(phrase);
        if (!match) continue;
        if (
          kind === "permission" &&
          (!isActionVerb(match[1]) ||
            example.test(phrase) ||
            /[?¿]/.test(phrase) ||
            cues.idea.test(phrase) ||
            cues.request.test(phrase))
        )
          continue;
        const offset = sentence.index + match.index;
        if (kind === "reference" && entry.text.slice(0, index + offset).trim()) continue;
        found.set(kind, { turn, line: source.line, column: source.column + offset, kind });
      }
    }
  }
  return found;
}

function skipCorrection(entry: Entry) {
  const prefix =
    /^(?:actually|i meant|mejor dicho|quise decir|quer[ií]a decir)[,:][ \t]+/i.exec(
      entry.text,
    )?.[0] ?? "";
  return {
    ...entry,
    text: entry.text.slice(prefix.length),
    source: { ...entry.source, column: prefix.length + 1 },
  };
}

function permissions(clauses: Clause[]) {
  const result = new Map<string, Clause | null>();
  for (const clause of clauses) {
    const conditions = clause.conditions
      .map((c) => JSON.stringify([c.atom, c.positive, c.exception]))
      .sort();
    const key = JSON.stringify([clause.action, conditions]);
    const prior = result.get(key);
    // Mixed instructions in one message need a within-turn analysis.
    result.set(key, prior === undefined || prior?.norm === clause.norm ? clause : null);
  }
  return result;
}

interface History {
  previous: number;
  rules: Map<string, { norm: Clause["norm"]; turn: number }>;
}

export function analyzeTurns(turns: readonly Turn[]) {
  const signals: TurnSignal[] = [];
  const diagnostics: TurnDiagnostic[] = [];
  const review = reviewQueue<{ turn: number }>();
  const threads = new Map<string, History>();
  let analyzed = 0;
  for (const [index, input] of turns.entries()) {
    const text = humanText(input);
    if (!text.trim()) continue;
    analyzed++;
    const turn = index + 1;
    const history: History = threads.get(input.thread) ?? { previous: 0, rules: new Map() };
    const previous = history.previous;
    history.previous = turn;
    threads.set(input.thread, history);
    const entry = {
      text,
      id: "turn",
      kind: "prompt",
      holes: 0,
      source: { path: "", line: 1, column: 1 },
    };
    const found = findCues(entry, turn);
    signals.push(...found.values());
    const cue = previous ? found.get("correction") : found.get("reference");
    if (cue) {
      const code = previous ? "turn.revision" : "turn.reference";
      diagnostics.push({
        code,
        message: advice[code],
        severity: "warning",
        turn,
        line: cue.line,
        column: cue.column,
        ...(previous ? { previous } : {}),
      });
    }
    const corrected = skipCorrection(entry);
    const { clauses, abstentions } = analyzeClauses(corrected);
    review.add({ turn }, corrected, abstentions);
    for (const [key, clause] of permissions(clauses)) {
      if (!clause) {
        history.rules.delete(key);
        continue;
      }
      const prior = history.rules.get(key);
      if (prior && prior.norm !== clause.norm) {
        const { line, column } = clause.source;
        diagnostics.push({
          code: "turn.permission",
          severity: "warning",
          message: advice["turn.permission"],
          turn,
          line,
          column,
          previous: prior.turn,
        });
      }
      history.rules.set(key, { norm: clause.norm, turn });
    }
  }
  return {
    analyzed,
    review: review.report(),
    skipped: turns.length - analyzed,
    threads: threads.size,
    signals,
    diagnostics,
  };
}
