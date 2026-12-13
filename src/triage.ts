import type { Entry } from "./catalog.ts";
import { canonicalProposalAction, type compileExceptions } from "./compiler.ts";
import { englishObject, modal, modalCue, politePrefix } from "./modal.ts";
import { qualifier } from "./passages.ts";

export interface PrerequisiteReading {
  index: number;
  kind: "instruction" | "description" | "exception" | "uncertain";
  related?: number;
}

export const prerequisite = /\bonly\s+(?:if|when)\b/i;
const emphasizedKeyword =
  /(?<![\w*_\\])(\*{1,3}|_{1,3})(only(?:\s+(?:if|when))?|if|when)\1(?![\w*_])/gi;

function classify(text: string): PrerequisiteReading["kind"] {
  const parts = text.replace(/[.!;]$/, "").split(prerequisite);
  if (parts.length !== 2) return "uncertain";
  const [before, after] = parts.map((part) => part.trim());
  const [condition, action, extra] = before ? [after, before] : after.split(/[:,] /);
  if (
    !action ||
    extra !== undefined ||
    !/^[a-z0-9 -]+$/i.test(condition) ||
    qualifier.test(condition)
  )
    return "uncertain";
  const command = action.replace(/,$/, "").replace(politePrefix, "");
  const cue = modalCue(command);
  const force = modal.find(([, pattern]) => pattern.test(cue));
  if (force && force[0] !== "must") return "uncertain";
  const verb = force ? cue.replace(force[1], "") : command;
  if (
    qualifier.test(verb) ||
    /\b(?:allowed|permitted|required|expected|authorized|has|have) to\b|[\uFFFC&|]/i.test(verb)
  )
    return "uncertain";
  const object = /^\S+ (.+)$/.exec(verb)?.[1];
  const determined = !!object && englishObject.test(object);
  const explicit = !!force || (determined && /^escalate /i.test(verb));
  // An action word can modify a subject, as in “Build logs appear”.
  if (
    (explicit || !object || determined || /^(?:it|them)$/i.test(object)) &&
    canonicalProposalAction(verb, explicit, false)
  )
    return "instruction";
  if (
    /^(?:(?:the|an?) )?(?:[a-z-]+ ){1,3}(?:is|are|has|have|was|were)\b|^(?:the|an?) (?:[a-z-]+ ){1,3}[a-z]+s$/i.test(
      command,
    )
  )
    return "description";
  return "uncertain";
}

export function triagePrerequisites(entry: Entry, compiled: ReturnType<typeof compileExceptions>) {
  const { nodes, scopes, relations, exceptions, diagnostics } = compiled;
  const readings: PrerequisiteReading[] = [];
  if (compiled.coverage.holes || entry.branches?.length) return readings;
  const masked = new Map(scopes.map((s) => [s.id, s.text]));
  const indices = new Map(nodes.map((n, i) => [n.id, i]));
  const prior = new Map<string, number>();
  for (const { kind, from, to } of relations)
    if (kind === "refers" || kind === "candidate" || kind === "continues")
      prior.set(from, indices.get(to)!);
  const notes = new Set(
    diagnostics.filter((d) => d.code === "semantic.unboundException").map((d) => d.source),
  );
  for (const { rule, exception } of exceptions) {
    notes.add(exception.source);
    prior.set(exception.id, indices.get(rule.id)!);
  }
  for (const [index, node] of nodes.entries()) {
    if (node.kind !== "unresolved" || !node.parent || !node.passage) continue;
    const { offset } = node.passage;
    const text = masked.get(node.parent)!.slice(offset, offset + node.end - node.start);
    if (/[¿?]/.test(text)) continue;
    const related = prior.get(node.id);
    if (notes.has(node.source)) readings.push({ index, kind: "exception", related });
    else if (node.reason === "ambiguous") {
      const plain = text.replace(emphasizedKeyword, "$2");
      if (!prerequisite.test(plain)) continue;
      readings.push({
        index,
        kind: compiled.uncertain.has(node.start) ? "uncertain" : classify(plain),
        related,
      });
    }
  }
  return readings;
}
