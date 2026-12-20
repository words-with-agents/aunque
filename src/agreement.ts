import { guardGroups, guardHolds, type Guard } from "./guard-groups.ts";
import type { Norm } from "./logic.ts";

export interface AgreementReading {
  norm: Norm;
  action: string;
  /** Offsets are UTF-16 positions in the text both readings quote. */
  conditions: readonly {
    atom: string;
    positive: boolean;
    anyOf?: number;
    start?: number;
    end?: number;
  }[];
  frequency?: "always";
  temporal?: { relation: string; action: string; event: boolean };
}

/** What one reading requires in a scenario. */
export type Verdict =
  | { applies: false }
  | {
      applies: true;
      norm: Norm;
      action: string;
      frequency?: "always";
      temporal?: AgreementReading["temporal"];
    };

export interface Scenario {
  atoms: Record<string, boolean>;
  a: Verdict;
  b: Verdict;
}

export type Agreement =
  | { equal: true }
  | { equal: false; scenario: Scenario }
  | { equal: false; reason: "too many atoms" };

const maxAtoms = 8;

const words = (text: string) => text.normalize().trim().replace(/\s+/g, " ");
const key = (text: string) => words(text).toLowerCase();

function verdict(reading: AgreementReading, holds: boolean): Verdict {
  if (!holds) return { applies: false };
  const { norm, frequency, temporal } = reading;
  return {
    applies: true,
    norm,
    action: words(reading.action),
    ...(frequency && { frequency }),
    ...(temporal && {
      temporal: { ...temporal, action: words(temporal.action) },
    }),
  };
}

function same(a: Verdict, b: Verdict) {
  if (!a.applies || !b.applies) return a.applies === b.applies;
  return (
    a.norm === b.norm &&
    a.action === b.action &&
    a.frequency === b.frequency &&
    a.temporal?.relation === b.temporal?.relation &&
    a.temporal?.action === b.temporal?.action &&
    a.temporal?.event === b.temporal?.event
  );
}

type Condition = AgreementReading["conditions"][number];

function occurrence(c: Condition) {
  if (c.start === undefined || c.end === undefined) return;
  // Allow "the review is approved" to match "approved" at the same end
  // position. Keep conjunctions, negation and other qualifiers in the key.
  const predicate = key(c.atom).replace(/^(?:the |a |an )?\p{L}+ (?:is|are) /u, "");
  return `${c.end}:${predicate}`;
}

/**
 * Two readings agree when, under every assignment of the conditions they share,
 * either both apply the same norm, action, frequency and timing or neither applies.
 */
export function compareReadings(a: AgreementReading, b: AgreementReading): Agreement {
  // Resolve missing ranges only when both readings together identify one occurrence.
  const unique = new Map<string, string | undefined>();
  for (const c of [...a.conditions, ...b.conditions]) {
    const span = occurrence(c);
    if (!span) continue;
    const atom = key(c.atom);
    unique.set(atom, unique.has(atom) && unique.get(atom) !== span ? undefined : span);
  }

  const names: string[] = [];
  const variables = new Map<string, number>();
  const bind = (c: Condition) => {
    const atom = key(c.atom);
    const identity = occurrence(c) ?? unique.get(atom) ?? `text:${atom}`;
    const existing = variables.get(identity);
    if (existing !== undefined) return existing;
    const id = names.push(words(c.atom)) - 1;
    variables.set(identity, id);
    return id;
  };
  const first = a.conditions.map(bind);
  const second = b.conditions.map(bind);

  if (names.length > maxAtoms) return { equal: false, reason: "too many atoms" };
  const label = names.map((name, i) =>
    names.indexOf(name) === i && names.lastIndexOf(name) === i ? name : `${name} (${i + 1})`,
  );
  const guard = (reading: AgreementReading, ids: number[]) =>
    guardGroups(
      reading.conditions.map(({ positive, anyOf }, i): Guard[number] => [ids[i], positive, anyOf]),
    );
  const left = guard(a, first);
  const right = guard(b, second);
  for (let mask = 0; mask < 2 ** names.length; mask++) {
    const x = verdict(a, guardHolds(left, mask));
    const y = verdict(b, guardHolds(right, mask));
    if (same(x, y)) continue;
    const atoms = Object.fromEntries(label.map((name, i) => [name, Boolean(mask & (1 << i))]));
    return { equal: false, scenario: { atoms, a: x, b: y } };
  }
  return { equal: true };
}
