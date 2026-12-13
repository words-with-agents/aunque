import { analyzeClauses } from "./clauses.ts";
import type { Diagnostic, Entry, Location } from "./catalog.ts";
import type { Norm } from "./logic.ts";
import { score, type Annotation, type Example } from "./score.ts";

export interface RevisionDiagnostic extends Diagnostic {
  related?: Location;
}

interface Unit {
  source: Location;
  action: string;
  norm: Norm | "fact";
  conditions: string;
  exceptions: string;
}

const guardKey = (unit: Unit) => JSON.stringify([unit.conditions, unit.exceptions]);

const messages = {
  added: "The revision adds a unit.",
  removed: "The revision drops a unit.",
  inverted: "A prohibition changed direction.",
  strengthened: "A permission became a requirement.",
  modality: "The force of this instruction changed.",
  condition: "The conditions for this action changed.",
  exception: "The exceptions for this action changed.",
  ambiguous: "Multiple revisions of the same action could match.",
  repeated: "This unit already appeared in the same version.",
  unclassified: "Review this unclassified text before measuring density.",
};

export function compareRevisions(
  before: Entry,
  after: Entry,
  options: { tokens?: number; facts?: readonly string[] } = {},
) {
  const diagnostics: RevisionDiagnostic[] = [];
  function report(code: keyof typeof messages, source: Location, related?: Location) {
    diagnostics.push({
      code: "revision." + code,
      severity: ["ambiguous", "repeated", "unclassified"].includes(code) ? "warning" : "error",
      message: messages[code],
      source,
      ...(related && { related }),
    });
  }

  const facts = new Set(options.facts);
  function collect(entry: Entry) {
    const { clauses, abstentions } = analyzeClauses(entry);
    const units = new Map<string, Unit>();
    const count = { facts: 0, instructions: 0, abstentions: 0 };
    function add(unit: Unit) {
      const key = JSON.stringify([unit.action, unit.norm, guardKey(unit)]);
      const first = units.get(key);
      if (first) report("repeated", unit.source, first.source);
      else {
        units.set(key, unit);
        if (unit.norm === "fact") count.facts++;
        else count.instructions++;
      }
    }
    function skip(source: Location) {
      count.abstentions++;
      report("unclassified", source);
    }
    const rows = Object.groupBy([...clauses, ...abstentions], (span) => span.source.line);
    for (const [i, line] of entry.text.split("\n").entries()) {
      if (!line.trim()) continue;
      const number = entry.source.line + i;
      const column = i ? 1 : entry.source.column;
      const spans = (rows[number] ?? []).sort((a, b) => a.source.column - b.source.column);
      const only = spans[0];
      if (
        spans.length === 1 &&
        "reason" in only &&
        only.reason === "unsupported" &&
        facts.has(line.trim())
      ) {
        add({
          source: only.source,
          action: line.trim(),
          norm: "fact",
          conditions: "[]",
          exceptions: "[]",
        });
        continue;
      }
      let start = 0;
      for (const span of spans) {
        const offset = span.source.column - column;
        if (!/^\s*(?:(?:[-+*]|\d+[.)])\s+)?(?:\*\*)?$/.test(line.slice(start, offset)))
          skip({ path: entry.source.path, line: number, column: column + start });
        start = span.endColumn - column;
        if ("reason" in span) skip(span.source);
        else {
          const signature = (exception: boolean) =>
            JSON.stringify(
              span.conditions
                .filter((condition) => condition.exception === exception)
                .map(({ atom, positive }) => JSON.stringify([atom, positive]))
                .sort(),
            );
          add({
            source: span.source,
            action: span.action,
            norm: span.norm,
            conditions: signature(false),
            exceptions: signature(true),
          });
        }
      }
      if (line.slice(start).trim())
        skip({ path: entry.source.path, line: number, column: column + start });
    }
    if (entry.holes && !count.abstentions) skip(entry.source);
    return { units, count };
  }

  const left = collect(before),
    right = collect(after);
  const annotations: Annotation[] = [];
  const examples: Example[] = [];
  function pair(a?: Unit, b?: Unit) {
    const same =
      !!a &&
      !!b &&
      a.norm === b.norm &&
      a.conditions === b.conditions &&
      a.exceptions === b.exceptions;
    const id = String(examples.length + 1);
    examples.push({
      id,
      expected: a ? ["present"] : [],
      observed: b ? [same ? "present" : "changed"] : [],
    });
    if (a) annotations.push({ id, kind: a.norm === "fact" ? "fact" : "instruction", kept: same });
    if (!a) report("added", b!.source);
    else if (!b) report("removed", a.source);
    else {
      if (a.conditions !== b.conditions) report("condition", b.source, a.source);
      if (a.exceptions !== b.exceptions) report("exception", b.source, a.source);
      if (a.norm !== b.norm) {
        const code =
          a.norm === "may" && b.norm === "must"
            ? "strengthened"
            : (a.norm === "mustNot" || b.norm === "mustNot") &&
                a.norm !== "needNot" &&
                b.norm !== "needNot"
              ? "inverted"
              : "modality";
        report(code, b.source, a.source);
      }
    }
  }

  for (const [key, a] of left.units) {
    const b = right.units.get(key);
    if (!b) continue;
    pair(a, b);
    left.units.delete(key);
    right.units.delete(key);
  }

  let ambiguous = false;
  const old = Map.groupBy(left.units.values(), (u) => u.action);
  const fresh = Map.groupBy(right.units.values(), (u) => u.action);
  for (const action of new Set([...old.keys(), ...fresh.keys()])) {
    const a = new Set(old.get(action));
    const b = new Set(fresh.get(action));
    const scopes = Map.groupBy(b, guardKey);
    for (const [guard, items] of Map.groupBy(a, guardKey)) {
      const matches = scopes.get(guard);
      if (items.length === 1 && matches?.length === 1) {
        pair(items[0], matches[0]);
        a.delete(items[0]);
        b.delete(matches[0]);
      }
    }
    if (a.size === 1 && b.size === 1) pair([...a][0], [...b][0]);
    else if (!a.size) for (const item of b) pair(undefined, item);
    else if (!b.size) for (const item of a) pair(item);
    else {
      ambiguous = true;
      for (const item of [...a, ...b]) report("ambiguous", item.source);
    }
  }

  const partial = ambiguous || left.count.abstentions || right.count.abstentions;
  return {
    before: left.count,
    after: right.count,
    diagnostics,
    score:
      options.tokens === undefined || partial ? null : score(options.tokens, annotations, examples),
  };
}
