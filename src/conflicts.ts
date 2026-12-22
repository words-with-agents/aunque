import type { Clause } from "./clauses.ts";
import type { Diagnostic, Location } from "./catalog.ts";
import { evaluate, type Policy, type Decision } from "./logic.ts";
import { guardGroups, guardHolds, type Guard } from "./guard-groups.ts";

type AtomReference = { clause: number; condition: number; atom: string };

export interface ReviewedRelation {
  left: AtomReference;
  right: AtomReference;
  kind: "equivalent" | "implies" | "excludes";
  approved: true;
}

export interface ConflictOptions {
  /** Action texts a person reviewed as naming one action. Overlapping lists join. */
  sameActions?: readonly (readonly string[])[];
  reviewedRelations?: readonly ReviewedRelation[];
  scope?: (clause: Clause) => string | undefined;
  rank?: (clause: Clause) => number;
  /** Refines repeated-rule comparisons. Parts listed in `sameActions` compare as one text. */
  duplicateKey?: (clause: Clause) => string | readonly string[] | undefined;
  /** Recover plain condition text when internal atom IDs also encode branch identities. */
  conditionText?: (clause: Clause, condition: number) => string | undefined;
  maxAtoms?: number;
}
export interface ConflictGroup {
  indices: number[];
  atoms: { clause: number; condition: number }[];
  domain: Guard[];
  guards: Guard[][];
  policy: Policy;
  decisions: Decision[];
}
export interface ConflictDiagnostic extends Diagnostic {
  code:
    | "logic.conflict"
    | "logic.uncertainOutcome"
    | "logic.duplicate"
    | "logic.impossible"
    | "logic.limit";
  related?: Location;
  witness?: { group: number; scenario: number; values: boolean[] };
}

export const rewordedNote =
  " The actions are worded differently and compared by a reviewed equivalence.";

/** Maps an action text to one text shared by every phrasing reviewed as the same action. */
export function sameActionKey(lists: readonly (readonly string[])[] = []) {
  if (!Array.isArray(lists)) throw new TypeError("Expected a list of reviewed action lists.");
  const parent = new Map<string, string>();
  const root = (text: string) => {
    let top = text;
    for (let up = parent.get(top); up !== undefined; up = parent.get(top)) top = up;
    // Point every text on the way at the top, so long chains stay cheap.
    for (let up = parent.get(text); up !== undefined && up !== top; up = parent.get(text)) {
      parent.set(text, top);
      text = up;
    }
    return top;
  };
  for (const list of lists) {
    if (
      !Array.isArray(list) ||
      list.some((text) => typeof text !== "string" || !text.trim()) ||
      new Set(list).size < 2
    )
      throw new TypeError("Review at least two distinct nonblank action texts per list.");
    const head = root(list[0]);
    for (const text of list) if (root(text) !== head) parent.set(root(text), head);
  }
  return root;
}

// Success and failure might describe different attempts. Prefer a witness that
// needs no such assumption. Neither outcome implies the absence of the other.
function opposedOutcomes(names: (string | undefined)[]) {
  const masks: number[] = [];
  const outcomes = names.map(
    (name) => name && /^(?:the )?([a-z][\w-]*) (pass(?:es)?|succeeds?|fails?)$/i.exec(name),
  );
  for (const [i, a] of outcomes.entries()) {
    if (!a) continue;
    for (let j = 0; j < i; j++) {
      const b = outcomes[j];
      if (b && a[1] === b[1] && /^fail/i.test(a[2]) !== /^fail/i.test(b[2]))
        masks.push((1 << i) | (1 << j));
    }
  }
  return masks;
}

function relationGroups(
  clauses: readonly Clause[],
  keys: string[],
  relations: readonly ReviewedRelation[] = [],
) {
  if (!Array.isArray(relations)) throw new TypeError("Expected a list of reviewed relations.");
  function group({ clause, condition, atom }: AtomReference) {
    if (
      !Number.isSafeInteger(clause) ||
      !Number.isSafeInteger(condition) ||
      typeof atom !== "string" ||
      !atom.trim() ||
      clauses[clause]?.conditions[condition]?.atom !== atom
    )
      throw new TypeError("Expected the original condition and atom at both indexes.");
    return keys[clause];
  }
  return Map.groupBy(relations, ({ approved, kind, left, right }) => {
    const key = group(left);
    if (
      approved !== true ||
      !["equivalent", "implies", "excludes"].includes(kind) ||
      key !== group(right) ||
      left.atom === right.atom
    )
      throw new TypeError("Review a relation between distinct atoms in the same action and scope.");
    return key;
  });
}

function domainGuard(relations: ReviewedRelation[], positions: Map<string, number>) {
  const constraints = new Map<string, Guard>();
  function imply(a: number, b: number, positive: boolean) {
    // Repeated citations of the same implication cost one check per assignment.
    constraints.set(`${a}:${b}:${positive}`, [
      [a, false],
      [b, positive],
    ]);
  }
  for (const { kind, left, right } of relations) {
    const a = positions.get(left.atom)!;
    const b = positions.get(right.atom)!;
    imply(a, b, kind !== "excludes");
    if (kind === "equivalent") imply(b, a, true);
  }
  return [...constraints.values()];
}

export function analyzeConflicts(clauses: readonly Clause[], options: ConflictOptions = {}) {
  const maxAtoms = options.maxAtoms ?? 8;
  if (!Number.isInteger(maxAtoms) || maxAtoms < 0 || maxAtoms > 8)
    throw new RangeError("Expected a limit between zero and eight conditions.");
  const groups: ConflictGroup[] = [],
    diagnostics: ConflictDiagnostic[] = [];
  const same = sameActionKey(options.sameActions);
  const keys = clauses.map((clause) => {
    const scope = options.scope?.(clause);
    return JSON.stringify([scope === undefined, scope ?? clause.entryId, same(clause.action)]);
  });
  const note = (a: Clause, b: Clause) => (a.action === b.action ? "" : rewordedNote);
  const refine = (clause: Clause) => [options.duplicateKey?.(clause) ?? []].flat();
  const buckets = Map.groupBy(clauses.keys(), (i) => keys[i]);
  const reviewed = relationGroups(clauses, keys, options.reviewedRelations);
  for (const [key, indices] of buckets) {
    const atoms: ConflictGroup["atoms"] = [];
    const positions = new Map<string, number>();
    for (const clause of indices) {
      clauses[clause].conditions.forEach(({ atom }, condition) => {
        if (!positions.has(atom)) {
          positions.set(atom, atoms.length);
          atoms.push({ clause, condition });
        }
      });
    }
    const source = clauses[indices[0]].source;
    // evaluate compares pairs of rules in every scenario. Limit that work too.
    if (atoms.length > maxAtoms || 2 ** atoms.length * indices.length ** 2 > 65536) {
      diagnostics.push({
        code: "logic.limit",
        severity: "warning",
        message: "Skipped this group. Narrow the scope or reduce the number of conditions.",
        source,
      });
      continue;
    }

    const domain = domainGuard(reviewed.get(key) ?? [], positions);
    const scenarios = Array.from({ length: 2 ** atoms.length }, (_, i) => ({
      id: String(i),
      inScope: guardHolds(domain, i),
    }));
    const guards: Guard[][] = [];
    const rules = indices.map((i) => {
      const c = clauses[i];
      const guard = guardGroups(
        c.conditions.map(({ atom, positive, anyOf }) => [positions.get(atom)!, positive, anyOf]),
      );
      guards.push(guard);
      const cases = scenarios
        .filter(({ inScope }, s) => inScope && guardHolds(guard, s))
        .map((s) => s.id);
      return { id: String(i), cases, norm: c.norm, rank: options.rank?.(c) ?? 0 };
    });
    const group = groups.length;
    const policy = { action: String(group), scenarios, rules };
    const decisions = evaluate(policy);
    groups.push({ indices, atoms, domain, guards, policy, decisions });
    const originals = new Map<string, Clause>();
    for (const rule of rules) {
      const clause = clauses[Number(rule.id)];
      const { source } = clause;
      if (!rule.cases.length) {
        diagnostics.push({
          code: "logic.impossible",
          severity: "warning",
          message: "No assignment satisfies all of these conditions.",
          source,
        });
        continue;
      }
      const signature = JSON.stringify([
        rule.norm,
        rule.rank,
        rule.cases,
        refine(clause).map(same),
      ]);
      const related = originals.get(signature);
      if (related) {
        diagnostics.push({
          code: "logic.duplicate",
          severity: "warning",
          message:
            "Review repeated instructions with the same authority and applicability." +
            (note(clause, related) ||
              (refine(clause).join() === refine(related).join() ? "" : rewordedNote)),
          source,
          related: related.source,
        });
      } else originals.set(signature, clause);
    }
    const opposed = opposedOutcomes(
      atoms.map(({ clause, condition }) =>
        options.conditionText
          ? options.conditionText(clauses[clause], condition)
          : clauses[clause].conditions[condition].atom,
      ),
    );
    const witnesses = new Map<string, ConflictDiagnostic>();
    for (const [scenario, decision] of decisions.entries()) {
      const uncertain = opposed.some((mask) => (scenario & mask) === mask);
      for (const [left, right] of decision.conflicts) {
        const pair = left + ":" + right;
        const previous = witnesses.get(pair);
        if (previous && (uncertain || previous.code === "logic.conflict")) continue;
        witnesses.set(pair, {
          code: uncertain ? "logic.uncertainOutcome" : "logic.conflict",
          severity: "warning",
          message:
            (uncertain
              ? "Check whether success and failure can apply to the same subject in one scenario."
              : "Check two incompatible instructions under the same conditions.") +
            note(clauses[Number(left)], clauses[Number(right)]),
          source: clauses[Number(left)].source,
          related: clauses[Number(right)].source,
          witness: { group, scenario, values: atoms.map((_, i) => Boolean(scenario & (1 << i))) },
        });
      }
    }
    diagnostics.push(...witnesses.values());
  }
  return { groups, diagnostics };
}

export { conflictProof } from "./lean.ts";
