import { analyzeClauses, proseLines, type Clause } from "./clauses.ts";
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
    /\b(?:you (?:can|may)(?!['’]t|\s+not\b)|(?<!not )allowed to|feel free to|(?<!no\s+)puedes|te permito|(?<!no )tienes permiso)\b/i,
  order: /\b(?:first|then|before|after|until|primero|despu[eé]s|antes de|luego|hasta que)\b/i,
  verification:
    /\b(?:verify|test|tests|check|measure|validate|evidence|pruebas?|verifica|comprueba|evidencia|mide|valida)\b/i,
  reference:
    /\b(?:same as before|as before|do that|do the same|the previous one|haz lo mismo|lo mismo que antes|como antes|lo de antes|lo anterior|haz eso)\b/i,
};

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
          (/[?¿]/.test(phrase) || cues.idea.test(phrase) || cues.request.test(phrase))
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

function permissions(entry: Entry) {
  const prefix =
    /^(?:actually|i meant|mejor dicho|quise decir|quer[ií]a decir)[,:][ \t]+/i.exec(
      entry.text,
    )?.[0] ?? "";
  const { clauses } = analyzeClauses({
    ...entry,
    text: entry.text.slice(prefix.length),
    source: { ...entry.source, column: prefix.length + 1 },
  });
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
    for (const [key, clause] of permissions(entry)) {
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
    skipped: turns.length - analyzed,
    threads: threads.size,
    signals,
    diagnostics,
  };
}
