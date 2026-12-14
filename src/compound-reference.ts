import type { Entry } from "./catalog.ts";
import { parsePrerequisite } from "./clauses.ts";
import type { compileExceptions } from "./compiler.ts";
import { readTerms, type Term } from "./guards.ts";
import { splitPrerequisite, type PrerequisitePart } from "./prerequisite-parts.ts";

// Limit state predicates to known states. Otherwise an incomplete phrase
// such as “and yet” becomes a proposition.
const states = new Set(
  "accepted active approved archived available blocked checked closed complete confirmed disabled enabled expired failed inactive incomplete invalid late locked missing offline online open paid pending ready rejected required reviewed signed unavailable unpaid valid validated verified waived".split(
    " ",
  ),
);

export function compoundReference(
  entry: Entry,
  compiled: ReturnType<typeof compileExceptions>,
  start: number,
  object: string,
  mention: number,
) {
  const split = splitPrerequisite(
    entry, start, compiled, (text) => readTerms(text, 0, "only", 0, states)?.length === 1,
  );
  if (!split || split.issues.length) return;
  const command = split.parts.find((p) => p.kind === "action");
  const pronoun = split.parts.find((p) => p.kind === "pronoun");
  if (!command || !/^[a-z]+$/i.test(command.text) || pronoun?.start !== start + mention) return;
  const tokens = split.parts.filter((p) =>
    ["open", "close", "condition", "and", "or", "unless"].includes(p.kind),
  );
  // Cap both distribution and nesting before expanding any alternatives.
  if (tokens.length > 40 || tokens.filter((p) => p.kind === "condition").length > 8) return;
  const action = command.text.toLowerCase() + " " + object;
  const boundary = tokens.findIndex((p) => p.kind === "unless");
  const main = groups(action, start, boundary < 0 ? tokens : tokens.slice(0, boundary), "only");
  const exception = boundary < 0 ? [] : groups(action, start, tokens.slice(boundary + 1), "unless");
  if (!main || !exception) return;
  const conditions = [...main, ...exception].flatMap((terms, anyOf) =>
    terms.length === 1 ? terms : terms.map((t) => ({ ...t, anyOf })),
  );
  const atoms = new Set(conditions.map(({ atom }) => atom));
  if (new Set([...atoms].map((atom) => atom.toLowerCase())).size !== atoms.size) return;
  return { action, norm: "mustNot" as const, conditions };
}

function groups(action: string, start: number, parts: PrerequisitePart[], kind: "only" | "unless") {
  let index = 0;
  let explicit: boolean | undefined;
  function group(): Term[][] | undefined {
    let result: Term[][] = [];
    let distribute = false;
    while (index < parts.length) {
      const part = parts[index++];
      let next: Term[][];
      if (part.kind === "open") {
        const nested = group();
        if (!nested || parts[index++]?.kind !== "close") return;
        next = nested;
      } else {
        if (part.kind !== "condition") return;
        if (
          !result.length &&
          /^not\s/i.test(part.text) &&
          ["and", "or"].includes(parts[index]?.kind)
        )
          return;
        const terms = readTerms(part.text, part.start - start, kind, 0, states);
        if (terms?.length !== 1 || !parsePrerequisite(action + " only if " + terms[0].atom)) return;
        const subject = terms[0].atom.includes(" ");
        if (explicit !== undefined && explicit !== subject) return;
        explicit = subject;
        next = [terms];
      }
      // A missing conjunction needs either missing operand. Distribute that
      // choice across both sets of groups, preserving each source citation.
      result = distribute
        ? result.flatMap((a) => next.map((b) => [...a, ...b]))
        : [...result, ...next];
      if (!parts[index] || parts[index].kind === "close") return result;
      distribute = parts[index++].kind === "and";
    }
  }
  const result = group();
  return index === parts.length ? result : undefined;
}
