import type { Entry } from "./catalog.ts";
import { headerCondition, proseSentences, type ClauseCondition } from "./clauses.ts";
import { compileExceptions, type CompileOptions } from "./compiler.ts";
import { citedPassages, referenceCue } from "./context.ts";
import { frequency, qualifier, type PassageRule } from "./passages.ts";

export type SequenceEvent = Extract<PassageRule, { kind: "limit" | "occurrences" }> & {
  conditions: ClauseCondition[];
  additive: boolean;
  entryId: string;
};

function supported(condition?: ClauseCondition) {
  return (
    condition &&
    /^[\w-]+(?: [\w-]+)*$/.test(condition.atom) &&
    !qualifier.test(condition.atom) &&
    !referenceCue(condition.atom, true)
  );
}

function read(sentence: string) {
  let command = sentence.replace(/[.!]$/, "");
  const prefix = /^((?:if|when|unless) [^,:]+)[,:] /i.exec(command);
  const suffix = /,? ((?:unless|if|when) .+)$/i.exec(command);
  const guard = prefix ?? suffix;
  const condition = guard ? headerCondition(guard[1]) : undefined;
  if (guard && !supported(condition)) return;
  if (prefix) command = command.slice(prefix[0].length);
  else if (suffix) command = command.slice(0, suffix.index);

  const additive = /^\w+ [\w-]+ again in \S+ \S+$/.test(command);
  const reading = frequency(additive ? command.replace(" again in ", " once in ") : command);
  if (!reading) return;
  return { ...reading, additive, condition };
}

type Binding = ReturnType<typeof compileExceptions>["exceptions"][number];

/** A repeated sentence alone does not require an additional action. */
export function compileSequences(
  entry: Entry,
  options: CompileOptions = {},
  exceptions?: (Omit<Binding, "conditions"> & { conditions?: ClauseCondition[] })[],
  uncertain?: ReadonlySet<number>,
): SequenceEvent[] {
  const { scope = entry.id, rank = 0 } = options;
  if (!exceptions && /This\s+rule\s+does\s+not\s+apply\b/i.test(entry.text))
    ({ exceptions, uncertain } = compileExceptions(entry, options));
  const byStart = new Map(
    exceptions?.map(({ rule, condition, conditions }) => [rule.start, conditions ?? [condition]]),
  );
  if (!Number.isSafeInteger(rank) || rank < 0) throw new RangeError("Expected a nonnegative rank.");
  const events: SequenceEvent[] = [];
  for (const row of citedPassages(entry)) {
    if (/\{\{|\$\{/.test(row.line)) return [];
    if (row.header || row.continues || row.wraps || row.item?.dependent) continue;
    if (
      row.guards.some(
        (g) => !supported(g.condition) || (g.kind === "list" && row.scope.kind !== "list"),
      )
    )
      continue;
    for (const { text, start: offset } of proseSentences(row.line)) {
      const reading = read(text);
      if (!reading) continue;
      const { condition, ...event } = reading;
      const conditions = row.guards.map((g) => g.condition!);
      if (condition) conditions.push(condition);
      const start = row.index + offset;
      const exception = byStart.get(start);
      if (uncertain?.has(start)) continue;
      if (exception) conditions.push(...exception);
      const source = { ...row.source, column: row.source.column + offset };
      events.push({
        ...event,
        entryId: entry.id,
        conditions,
        source,
        start,
        end: start + text.length,
        scope,
        rank,
      });
    }
  }
  return events;
}
