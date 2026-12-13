import { posix } from "node:path";
import { locate, type Source, type Location, type Diagnostic } from "./catalog.ts";
import { atxHeading, promptLines } from "./markdown.ts";
import { proseSentences } from "./clauses.ts";
import { promptContext } from "./context.ts";
import { prompt } from "./report.ts";

export interface SkillReference {
  source: Location;
  kind: "link" | "mention" | "resource";
  status: "resolved" | "missing" | "unchecked" | "ignored" | "ambiguous";
  target?: string;
  repeatedFrom?: Location;
}

export interface SkillLoad {
  path: string;
  initialBytes: number;
  referenceBytes: number;
  unmeasured: number;
}

function canonical(path: string) {
  const normalized = posix.normalize(path.replaceAll("\\", "/"));
  return normalized === "/" ? normalized : normalized.replace(/\/$/, "");
}

function isGuide(path: string) {
  return ["AGENTS.md", "CLAUDE.md"].includes(posix.basename(path));
}

function* prose(file: Source) {
  let header = /^---\r?\n/.test(file.text);
  let example: { depth: number; owner?: number } | undefined;
  for (const { line, index, headingOffset, listItems = [] } of promptLines(file, {
    prose: true,
    inlineComments: true,
  })) {
    if (header) {
      if (index && /^---\s*$/.test(line)) header = false;
      continue;
    }
    if (example?.owner !== undefined && !listItems.includes(example.owner)) example = undefined;
    const owner = listItems.at(-1);
    const heading = headingOffset === undefined ? null : atxHeading.exec(line.slice(headingOffset));
    if (heading && (!example || (owner === example.owner && heading[2].length <= example.depth)))
      example = /^(?:examples?|ejemplos?)\b/i.test(heading[3])
        ? { depth: heading[2].length, owner }
        : undefined;
    if (example || /^\s*(?:examples?|ejemplos?|for example|por ejemplo)\s*[:,]/i.test(line))
      continue;
    const text = line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, (code) =>
      " ".repeat(code.length),
    );
    yield { index, line, text };
  }
}

function resourceFilter(file: Source) {
  const { passages } = promptContext(prompt(file), { inlineComments: true });
  const optional = new Set<string>();
  for (const { scope, heading, introducesList } of passages.values()) {
    if (
      (scope.parent && optional.has(scope.parent)) ||
      ((heading || introducesList) && /\boptional\b/i.test(scope.text))
    )
      optional.add(scope.id);
  }
  return ({ line, column }: Location) => {
    const row = passages.get(line);
    if (!row || row.guards.length || optional.has(row.scope.id)) return false;
    if (row.continues && /\b(?:never|not|don['’]t)\s*$/i.test(row.scope.text.slice(0, row.offset)))
      return false;
    const start = column - row.source.column;
    const text = row.wraps
      ? row.scope.text.slice(row.offset + start).replaceAll("\n", " ")
      : row.line.slice(start);
    const instruction = proseSentences(text).next().value?.text ?? "";
    return !/\b(?:if|unless|when|optional|from|another|other|only\s+(?:after|before|while))\b/i.test(
      instruction,
    );
  };
}

function* sites(
  line: string,
  text: string,
  skill: boolean,
): Generator<{ kind: SkillReference["kind"]; value: string; offset: number }> {
  if (skill) {
    const input =
      /^\s*(?:(?:[-*+•]|\d+[.)])\s+)*(?:read|open|load|see|run|execute)\s+`((?:\.\/)?(?:references|scripts|assets)\/(?:[\w-]+\/)*[\w.-]+\.[\w-]+)`(?!`)/i.exec(
        line,
      );
    if (input) yield { kind: "resource", value: input[1], offset: input[0].indexOf("`") + 1 };
  }
  const pattern =
    /(?<![!\\])\[[^\]\n]*\]\(\s*(?:<([^>]+)>|((?:[^()\s]|\([^()]*\))+))(?:\s+["'][^"']*["'])?\s*\)|(?<![\w$\\])\$([a-z][a-z0-9-]*)(?![\w-])/g;
  for (const match of text.matchAll(pattern)) {
    if (match[3]) {
      yield { kind: "mention", value: match[3], offset: match.index };
    } else {
      const raw = match[1] ?? match[2];
      const offset = match.index + match[0].indexOf(raw, match[0].indexOf("](") + 2);
      yield { kind: "link", value: raw, offset };
    }
  }
}

function destination(
  path: string,
  raw: string,
  inventory: Set<string>,
  complete: boolean,
): Pick<SkillReference, "status" | "target"> {
  let local: string;
  try {
    local = decodeURIComponent(raw.split(/[?#]/, 1)[0]);
  } catch {
    return { status: "unchecked" };
  }
  if (!local || /^(?:[a-z][\w+.-]*:|[~/\\])/i.test(local)) return { status: "ignored" };
  const target = canonical(posix.join(posix.dirname(path), local));
  if (target === path && raw.includes("#")) return { status: "ignored" };
  if (target === ".." || target.startsWith("../")) return { status: "ignored" };
  return {
    target,
    status: inventory.has(target) ? "resolved" : complete ? "missing" : "unchecked",
  };
}

export function analyzeSkills(
  files: readonly Source[],
  options: { inventory?: readonly string[]; complete?: boolean } = {},
) {
  const sources = new Map(files.map((file) => [canonical(file.path), file]));
  if (sources.size !== files.length) throw new TypeError("Expected distinct source paths.");
  const inventory = new Set([...sources.keys(), ...(options.inventory ?? []).map(canonical)]);
  const names = new Map<string, string | null>();
  for (const path of inventory) {
    if (posix.basename(path) !== "SKILL.md") continue;
    const name = posix.basename(posix.dirname(path));
    names.set(name, names.has(name) ? null : path);
  }

  const diagnostics: Diagnostic[] = [];
  const references: SkillReference[] = [];
  const skills: SkillLoad[] = [];
  const repetitions: { source: Location; repeatedFrom: Location }[] = [];
  const firstLine = new Map<string, Location>();
  const graph = new Map<string, SkillReference[]>();
  function warn(source: Location, code: string, message: string) {
    diagnostics.push({
      code,
      message,
      source,
      severity: code.endsWith(".missing") ? "error" : "warning",
    });
  }
  function compareLine(file: Source, line: string, text: string, index: number) {
    if (/^\s*[#|]/.test(line)) return;
    const prefix = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?/.exec(line)![0].length;
    const prose = text
      .slice(prefix)
      .replace(/\]\([^)]+\)/g, "]")
      .trim()
      .replace(/\s+/g, " ");
    if (prose.length < 80) return;
    // Keep distinct inline identifiers and link targets distinct even when the prose matches.
    const key = line.slice(prefix).trim().replace(/\s+/g, " ");
    const source = locate(file, index + prefix);
    const repeatedFrom = firstLine.get(key);
    if (!repeatedFrom) firstLine.set(key, source);
    else if (repeatedFrom.path !== file.path) {
      repetitions.push({ source, repeatedFrom });
      warn(
        source,
        "skill.repeatedLine",
        "Review whether this shared wording should have a single source.",
      );
    }
  }

  function edges(path: string, file: Source, standalone = false) {
    const cached = graph.get(path);
    if (cached) return cached;
    const links: SkillReference[] = [];
    graph.set(path, links);
    if (!/\.md$/i.test(path)) return links;
    const first = new Map<string, Location>();
    const skill = posix.basename(path) === "SKILL.md";
    let required: ((source: Location) => boolean) | undefined;

    for (const { text, line, index } of prose(file)) {
      if (skill) compareLine(file, line, text, index);
      for (const { kind, value, offset } of sites(line, text, skill)) {
        if (standalone && kind !== "link") continue;
        const source = locate(file, index + offset);
        if (kind === "resource") {
          required ??= resourceFilter(file);
          if (!required(source)) continue;
        }
        let ref: SkillReference;
        if (kind === "mention") {
          const before = text.slice(0, offset).trimEnd();
          if (
            before &&
            !/(?:^|\s)(?:use|call|run|invoke|with|or|and|usa|usar|ejecuta|invoca|con|o|y)$|[-*:,]$/i.test(
              before,
            )
          )
            continue;
          const target = names.get(value);
          if (target === undefined) continue;
          ref = target
            ? { kind: "mention", source, target, status: "resolved" }
            : { kind: "mention", source, status: "ambiguous" };
        } else {
          ref = { kind, source, ...destination(path, value, inventory, !!options.complete) };
        }
        if (ref.status === "missing")
          warn(
            source,
            isGuide(path) ? "guide.missing" : "skill.missing",
            "Local reference absent from the complete inventory.",
          );
        if (standalone) continue;
        references.push(ref);
        if (ref.status === "ambiguous")
          warn(
            source,
            "skill.ambiguous",
            "Multiple skills have this name. Link to the intended file.",
          );
        if (ref.status !== "resolved") continue;
        links.push(ref);
        // Two instructions can request different sections of one file.
        if (kind === "resource") continue;
        const key = ref.target + (value.match(/[?#].*$/)?.[0] ?? "");
        const prior = first.get(key);
        if (prior) {
          ref.repeatedFrom = prior;
          warn(source, "skill.repeated", "Check whether this repeated reference is needed.");
        } else first.set(key, source);
      }
    }
    return links;
  }

  const finished = new Set<string>();
  for (const [path, file] of sources) {
    if (posix.basename(path) !== "SKILL.md") continue;
    const load = {
      path,
      initialBytes: Buffer.byteLength(file.text),
      referenceBytes: 0,
      unmeasured: 0,
    };
    skills.push(load);
    const seen = new Set([path]);
    const open = new Set([path]);
    const stack = [{ path, links: edges(path, file).values() }];
    while (stack.length) {
      const current = stack[stack.length - 1];
      const next = current.links.next();
      if (next.done) {
        open.delete(current.path);
        finished.add(current.path);
        stack.pop();
        continue;
      }
      const { source, target } = next.value;
      if (!target) continue;
      if (open.has(target) && !finished.has(current.path))
        warn(source, "skill.cycle", "This reference leads back to an active document.");
      if (seen.has(target)) continue;
      seen.add(target);
      const child = sources.get(target);
      if (!child) {
        load.unmeasured++;
        continue;
      }
      load.referenceBytes += Buffer.byteLength(child.text);
      open.add(target);
      stack.push({ path: target, links: edges(target, child).values() });
    }
  }
  if (options.complete) {
    for (const [path, file] of sources) if (isGuide(path)) edges(path, file, true);
  }
  return { skills, references, repetitions, diagnostics };
}
