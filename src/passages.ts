import type { Entry, Location } from "./catalog.ts";
import { isActionVerb, proseSentences } from "./clauses.ts";
import type { CompileOptions } from "./compiler.ts";
import { citedPassages } from "./context.ts";

type Reading =
  | {
      kind: "limit";
      action: string;
      object: string;
      identity: "same" | "named";
      maximum: number;
      per: string;
    }
  | {
      kind: "occurrences";
      action: string;
      object: string;
      per: string;
      counts: { id: string; count: number }[];
    }
  | {
      kind: "repeat";
      actor: string;
      before: string;
      condition?: string;
      after: string;
      forbidden?: string;
    }
  | { kind: "advance"; condition: string; finish?: "requested" }
  | { kind: "exclusive"; action: string; object: string; actor: string };

export type PassageRule = Reading & {
  source: Location;
  start: number;
  end: number;
  scope: string;
  rank: number;
};

export const qualifier =
  /\b(?:and|or|but|nor|if|when|while|unless|except|provided|otherwise|until|only|not|never|before|after|may|must|should|can|without|no)\b/i;

export function frequency(
  text: string,
): Extract<Reading, { kind: "limit" | "occurrences" }> | undefined {
  const lead = /^Let (?:them|it) ([a-z ]+?) and /i.exec(text);
  if (lead && qualifier.test(lead[1])) return;
  const ban =
    /^(?:do not|never|you must not) ([a-z]+) the same ([a-z-]+) twice (?:for one|per) ([a-z-]+)$/i.exec(
      text.slice(lead?.[0].length),
    );
  if (ban && isActionVerb(ban[1]))
    return {
      kind: "limit",
      action: ban[1].toLowerCase(),
      object: ban[2],
      identity: "same",
      maximum: 1,
      per: ban[3],
    };

  const cap = /^([A-Za-z]+) (?:the same ([a-z-]+)|([A-Z][\w-]*)) at most once per ([a-z-]+)$/.exec(
    text,
  );
  if (cap && isActionVerb(cap[1]))
    return {
      kind: "limit",
      action: cap[1].toLowerCase(),
      object: cap[2] ?? cap[3],
      identity: cap[2] ? "same" : "named",
      maximum: 1,
      per: cap[4],
    };

  const required =
    /^([A-Za-z]+) ([A-Z][\w-]*) (once|twice) in ([a-z-]+) ([\w-]+)(?: and (once|twice) in \4 ([\w-]+))?$/.exec(
      text,
    );
  if (!required || !isActionVerb(required[1])) return;
  const [, verb, object, first, per, id, second, next] = required;
  const counts = [{ id, count: first === "twice" ? 2 : 1 }];
  if (second) {
    const count = second === "twice" ? 2 : 1;
    if (next === id) counts[0].count += count;
    else counts.push({ id: next, count });
  }
  return { kind: "occurrences", action: verb.toLowerCase(), object, per, counts };
}

function read(text: string): Reading | undefined {
  const advance =
    /^(?:(Finish the (?:requested phase|phase the (?:request|user) (?:asks|asked) for)),? and )?(?:go on|advance|proceed) to the next( phase)? only when ([a-z0-9 -]+)(?:, since ([a-z0-9 -]+))?$/i.exec(
      text,
    );
  if (advance) {
    const [, finish, phase, condition, reason] = advance;
    if (
      (!finish && !phase) ||
      qualifier.test(condition) ||
      (reason && qualifier.test(reason.replace(/^\w+ing when /i, "")))
    )
      return;
    return { kind: "advance", condition, finish: finish ? "requested" : undefined };
  }

  const repeat =
    /^(?:([A-Za-z ]+): )?([A-Z][\w-]*) runs before ([a-z -]+),? and again (?:on|after) ([a-z -]+)(?:, never on ([a-z -]+))?$/.exec(
      text,
    );
  if (repeat) {
    const [, label, actor, first, after, forbidden] = repeat;
    const [before, condition, extra] = first.split(" when ");
    if (extra !== undefined) return;
    if (label && /\b(?:if|when|unless|never|not|example|optional|may|avoid|except)\b/i.test(label))
      return;
    if ([before, condition, after, forbidden].some((part) => part && qualifier.test(part))) return;
    return { kind: "repeat", actor, before, condition, after, forbidden };
  }
  return frequency(text);
}

/** Cited evidence for comparing interpretations. A second run need not entail a second load. */
export function compilePassages(entry: Entry, options: CompileOptions = {}): PassageRule[] {
  const { scope = entry.id, rank = 0 } = options;
  if (!Number.isSafeInteger(rank) || rank < 0) throw new RangeError("Expected a nonnegative rank.");
  const rules: PassageRule[] = [];
  for (const row of citedPassages(entry)) {
    if (row.header || row.guards.length || row.continues || row.wraps || row.item?.continuationRows)
      continue;
    for (const { text, start: offset } of proseSentences(row.line)) {
      if (/\{\{|\$\{|\?/.test(text)) continue;
      const start = row.index + offset;
      // Only a matching name and slash command may contribute masked inline literals.
      const command =
        text.startsWith("\uFFFC") &&
        /^(`([a-z][a-z0-9-]*)` starts only when the user types `\/\2`)(?:, so (.+)|[.!]?)$/.exec(
          entry.text.slice(start, start + text.length),
        );
      if (
        command && command[3] &&
        (/\{\{|\$\{/.test(command[3]) || qualifier.test(command[3].replace(": when ", ": ")))
      )
        continue;
      const reading: Reading | undefined = command
        ? { kind: "exclusive", action: "start", object: command[2], actor: "user" }
        : read(text.replace(/[.!]$/, ""));
      if (!reading || (row.item?.dependent && reading.kind !== "repeat")) continue;
      const source = { ...row.source, column: row.source.column + offset };
      const end = start + (command && command[3] ? command[1].length : text.length);
      rules.push({ ...reading, start, end, source, scope, rank });
    }
  }
  return rules;
}
