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

function overlap(a: { start?: number; end?: number }, b: { start?: number; end?: number }) {
  return Math.min(a.end!, b.end!) - Math.max(a.start!, b.start!);
}

/**
 * Two readings agree when, under every assignment of the conditions they share,
 * either both apply the same norm, action, frequency and timing or neither applies.
 * Conditions align by overlapping quoted ranges, or by identical text when a range is missing.
 */
export function compareReadings(a: AgreementReading, b: AgreementReading): Agreement {
  type Condition = AgreementReading["conditions"][number];
  const names: string[] = [];
  const variable = (name: string) => names.push(name) - 1;
  const ranged = (c: Condition) => c.start !== undefined && c.end !== undefined;
  const text = new Map<string, number>();
  const unranged = new Map<string, number>();
  const bound = (c: Condition, map: Map<string, number>) => {
    const id = map.get(key(c.atom)) ?? variable(words(c.atom));
    map.set(key(c.atom), id);
    return id;
  };

  const first = a.conditions.map((c) => {
    const id = ranged(c) ? variable(words(c.atom)) : bound(c, unranged);
    if (!text.has(key(c.atom))) text.set(key(c.atom), id);
    return id;
  });
  const claimed = new Set<number>();
  const own = new Map<string, number>();
  const second = b.conditions.map((c) => {
    if (ranged(c)) {
      let best = -1;
      let size = 0;
      for (const [i, other] of a.conditions.entries()) {
        const shared = ranged(other) && !claimed.has(i) ? overlap(c, other) : 0;
        if (shared > size) [best, size] = [i, shared];
      }
      if (best >= 0) {
        claimed.add(best);
        return first[best];
      }
      return unranged.get(key(c.atom)) ?? variable(words(c.atom));
    }
    return text.get(key(c.atom)) ?? bound(c, own);
  });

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
