import { analyzeClauses } from "./clauses.ts";
import type { Diagnostic, Entry, Location } from "./catalog.ts";
import { reviewCues } from "./turns.ts";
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
  added: "Only the revision has a recognized match for this unit.",
  removed: "The revision has no recognized match for this original unit.",
  timing: "Review timing or deadline wording in this unmatched passage.",
  constraint: "Review a possible restriction in this unmatched passage.",
  guard: "Review a possible condition or exception in this unmatched passage.",
  sequence: "Check that the numbered steps still run in the intended order.",
  inverted: "A prohibition changed direction.",
  strengthened: "A permission became a requirement.",
  modality: "The force of this instruction changed.",
  condition: "The conditions for this action changed.",
  exception: "The exceptions for this action changed.",
  ambiguous: "Multiple revisions of the same action could match.",
  repeated: "This unit already appeared in the same version.",
  unclassified: "Review this unclassified text before measuring density.",
};

const errors = new Set([
  "added",
  "removed",
  "inverted",
  "strengthened",
  "modality",
  "condition",
  "exception",
]);

function words(text: string) {
  return text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}_]+/gu, " ")
    .trim();
}

export function compareRevisions(
  before: Entry,
  after: Entry,
  options: { tokens?: number; facts?: readonly string[] } = {},
) {
  const diagnostics: RevisionDiagnostic[] = [];
  function report(
    code: keyof typeof messages,
    source: Location,
    related?: Location,
    uncertain = false,
  ) {
    diagnostics.push({
      code: "revision." + code,
      severity: !uncertain && errors.has(code) ? "error" : "warning",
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
    const steps: { ordinal: string; key: string; source: Location }[] = [];
    const unknown: { text: string; source: Location }[] = [];
    function add(unit: Unit, ordinal?: string) {
      const key = JSON.stringify([unit.action, unit.norm, guardKey(unit)]);
      if (ordinal) steps.push({ ordinal, key, source: unit.source });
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
      const ordinal = /^\s*(\d+)[.)]\s+/.exec(line)?.[1];
      if (
        spans.length === 1 &&
        "reason" in only &&
        only.reason === "unsupported" &&
        facts.has(line.trim())
      ) {
        add(
          {
            source: only.source,
            action: line.trim(),
            norm: "fact",
            conditions: "[]",
            exceptions: "[]",
          },
          ordinal,
        );
        continue;
      }
      let start = 0;
      for (const span of spans) {
        const offset = span.source.column - column;
        const gap = line.slice(start, offset);
        const connector = start > 0 && /^,?\s+and\s+(?:\*\*)?$/i.test(gap);
        if (!connector && !/^\s*(?:(?:[-+*•]|\d+[.)])\s+(?:\[ \]\s+)?)?(?:\*\*)?$/.test(gap))
          skip({ path: entry.source.path, line: number, column: column + start });
        start = span.endColumn - column;
        if ("reason" in span) {
          skip(span.source);
          unknown.push({ text: line.slice(offset, start), source: span.source });
        } else {
          const signature = (exception: boolean) =>
            JSON.stringify(
              span.conditions
                .filter((condition) => condition.exception === exception)
                .map(({ atom, positive }) => JSON.stringify([atom, positive]))
                .sort(),
            );
          add(
            {
              source: span.source,
              action: span.action,
              norm: span.norm,
              conditions: signature(false),
              exceptions: signature(true),
            },
            ordinal,
          );
        }
      }
      if (line.slice(start).trim())
        skip({ path: entry.source.path, line: number, column: column + start });
    }
    if (entry.holes && !count.abstentions) skip(entry.source);
    return {
      units,
      count,
      steps,
      unknown: Map.groupBy(unknown, (u) => u.text.replace(/\s+/g, " ")),
    };
  }

  const left = collect(before),
    right = collect(after);
  // Compare multisets. One edited sentence may replace several, so never guess a pair.
  function review(from: typeof left, to: typeof right) {
    const unmatched: string[] = [];
    for (const [key, passages] of from.unknown) {
      if (passages.length <= (to.unknown.get(key)?.length ?? 0)) continue;
      unmatched.push(" " + words(key) + " ");
      for (const { text, source } of passages)
        for (const { kind, offset } of reviewCues(text))
          if (kind !== "compound") report(kind, { ...source, column: source.column + offset });
    }
    // words() leaves no line break, so a match cannot span two passages.
    const joined = unmatched.join("\n");
    return (unit: Unit) => {
      if (unit.norm === "fact") return false;
      const object = words(unit.action.slice(unit.action.indexOf(" ") + 1));
      return !!object && joined.includes(" " + object + " ");
    };
  }
  const inOriginal = review(left, right),
    inRevision = review(right, left);
  const oldSteps = left.steps.filter((step) => right.units.has(step.key));
  const newSteps = right.steps.filter((step) => left.units.has(step.key));
  const longer = oldSteps.length > newSteps.length ? oldSteps : newSteps;
  const moved = longer.find(
    (_, i) =>
      oldSteps[i]?.key !== newSteps[i]?.key || oldSteps[i]?.ordinal !== newSteps[i]?.ordinal,
  );
  if (moved) report("sequence", moved.source);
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
    if (!a) report("added", b!.source, undefined, inOriginal(b!));
    else if (!b) report("removed", a.source, undefined, inRevision(a));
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

  const partial = moved || ambiguous || left.count.abstentions || right.count.abstentions;
  return {
    before: left.count,
    after: right.count,
    diagnostics,
    score:
      options.tokens === undefined || partial ? null : score(options.tokens, annotations, examples),
  };
}
