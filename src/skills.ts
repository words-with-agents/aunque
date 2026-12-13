import { posix } from "node:path";
import { locate, type Source, type Location, type Diagnostic } from "./catalog.ts";
import { atxHeading, promptLines } from "./markdown.ts";
import { proseSentences, startsWithGuard } from "./clauses.ts";
import { promptContext, type Passage } from "./context.ts";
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

const exampleIntro = /^\s*(?:examples?|ejemplos?|for example|por ejemplo)\s*[:,]/i;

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
    if (example || exampleIntro.test(line)) continue;
    const text = line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, (code) =>
      " ".repeat(code.length),
    );
    yield { index, line, text };
  }
}

const conditionalResource = /\b(?:if|unless|when|optional|from|another|other|only\s+(?:after|before|while))\b|\?/i;
const optionalLabel = /^(?:optional\b|[^.!?;:]*\(optional\))/i;
const parentheticalGuard = /\(\s*(?:if|unless|when)\b[^()]*\)/i;

function resourceRows(file: Source) {
  const { passages } = promptContext(prompt(file), { inlineComments: true });
  const lines = file.text.split("\n");
  const optional = new Set<string>();
  const rows = new Map<number, Passage>();
  let example: { depth: number; marker: string } | undefined;
  for (const row of passages.values()) {
    const depth = row.listItems.length;
    const marker = row.list?.trim().replace(/^\d+/, "");
    if (
      example &&
      (depth < example.depth || (depth === example.depth && marker && marker !== example.marker))
    )
      example = undefined;
    // proseRows omits example introductions, so check the line before a list starts.
    if (!example && marker) {
      let prior = row.source.line - 2;
      while (prior >= 0 && !lines[prior].trim()) prior--;
      if (prior >= 0 && exampleIntro.test(lines[prior].replaceAll("**", "")))
        example = { depth, marker };
    }
    const { scope, heading, introducesList } = row;
    const title = row.line.replaceAll("**", "");
    if (
      (scope.parent && optional.has(scope.parent)) ||
      ((heading || introducesList) &&
        (optionalLabel.test(title) || startsWithGuard(title) || parentheticalGuard.test(title))) ||
      (optionalLabel.test(title) && /^[^.!?;:]*:/.test(title))
    )
      optional.add(scope.id);
    if (example || heading || row.guards.length || optional.has(scope.id)) continue;
    rows.set(row.rowIndex, row);
  }
  return rows;
}

function* sites(
  line: string,
  text: string,
  skill?: Passage,
): Generator<{ kind: SkillReference["kind"]; value: string; offset: number }> {
  if (skill) {
    const instructions = skill.wraps
      ? skill.scope.text.slice(skill.offset).replaceAll("\n", " ")
      : skill.line;
    const sentences = proseSentences(instructions);
    if (skill.continues) {
      const prefix = skill.scope.text.slice(0, skill.offset).replaceAll("**", "");
      if (
        /\b(?:if|unless|when)\b[^.!?;]*$/i.test(prefix) ||
        /\b(?:never|not|don['’]t|or|may|can|could)(?:\s+ever)?\s*$/i.test(prefix)
      )
        sentences.next();
    }
    for (const { text: sentence, start } of sentences) {
      if (start >= skill.line.length) break;
      if (conditionalResource.test(sentence)) continue;
      const cue =
        /^(?:(?:[-*+•]|\d+[.)])\s+)*(?:reference(?:\*\*:|:\*\*)\s+)?(?:read|open|load|see|refer to|run|execute)(?:\*\*:?|:\*\*|:)?\s+/i.exec(
          sentence,
        );
      if (!cue) continue;
      // Match the literal paths against the original line at the masked sentence's offsets.
      const base = skill.source.column - 1 + start;
      const raw = line.slice(base, base + sentence.length);
      if (start + sentence.length <= skill.line.length) yield* commandInputs(raw, base);
      const input =
        /(?:\*{1,2}|_{1,2})?(`((?:\.\/)?(?:references|scripts|assets)\/(?:[\w-]+\/)*[\w.-]+\.[\w-]+)`)(?!`)/iy;
      const next = /(?:\*{1,2}|_{1,2})?(?:\s+\([^()]+\))?(?:,?\s+(?:[*_]{1,2})?(or)\b(?:[*_]{1,2})?(?=\s|[.!?;]|$)|,\s+(?:and\s+)?|\s+and\s+)/iy;
      const operands: { kind: "resource"; value: string; offset: number }[] = [];
      input.lastIndex = cue[0].length;
      for (let match; (match = input.exec(raw));) {
        operands.push({
          kind: "resource",
          value: match[2],
          offset: base + input.lastIndex - match[1].length + 1,
        });
        next.lastIndex = input.lastIndex;
        const separator = next.exec(sentence);
        if (!separator) break;
        if (separator[1]) {
          operands.length = 0;
          break;
        }
        input.lastIndex = next.lastIndex;
      }
      yield* operands;
    }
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

function* commandInputs(sentence: string, base: number) {
  if (
    !/^(?:run|execute)\s+`[^`]+`(?:\s+and\s+`[^`]+`)*[.!]?$/i.test(
      sentence,
    )
  )
    return;
  const inputs = [];
  for (const span of sentence.matchAll(/`([^`]+)`/g)) {
    const command =
      /^(?:node|python3?|bash|sh)\s+((?:\.\/)?scripts\/(?:[\w-]+\/)*(?!\.{1,2}(?=\s|$))[\w.-]+)(?:\s+[\w./=,-]+)*$/.exec(
        span[1],
      );
    if (!command) return;
    const value = command[1];
    inputs.push({
      kind: "resource" as const,
      value,
      offset: base + span.index + span[0].indexOf(value),
    });
  }
  yield* inputs;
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
    let resources: Map<number, Passage> | undefined;

    for (const { text, line, index } of prose(file)) {
      if (skill) compareLine(file, line, text, index);
      const row =
        skill && line.includes("`") && line.includes("/")
          ? (resources ??= resourceRows(file)).get(index)
          : undefined;
      for (const { kind, value, offset } of sites(line, text, row)) {
        if (standalone && kind !== "link") continue;
        const source = locate(file, index + offset);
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
