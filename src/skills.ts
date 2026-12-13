import { posix } from "node:path";
import { locate, type Source, type Location, type Diagnostic } from "./catalog.ts";
import { lines } from "./markdown.ts";

export interface SkillReference {
  source: Location;
  kind: "link" | "mention";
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

function* prose(file: Source) {
  let header = /^---\r?\n/.test(file.text);
  let example = 0;
  for (const { line, index } of lines(file)) {
    if (header) {
      if (index && /^---\s*$/.test(line)) header = false;
      continue;
    }
    const heading = /^ {0,3}(#{1,6})\s+(.+)/.exec(line);
    if (heading && (!example || heading[1].length <= example))
      example = /^(?:examples?|ejemplos?)\b/i.test(heading[2]) ? heading[1].length : 0;
    if (
      example ||
      /^(?: {4}|\t|\s*>|\s*(?:examples?|ejemplos?|for example|por ejemplo)\s*[:,])/i.test(line)
    )
      continue;
    const text = line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, (code) =>
      " ".repeat(code.length),
    );
    yield { index, line, text };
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
      severity: code === "skill.missing" ? "error" : "warning",
    });
  }
  function compareLine(file: Source, line: string, text: string, index: number) {
    if (/^\s*[#|]/.test(text)) return;
    const prefix = /^\s*(?:(?:[-*+]|\d+[.)])\s+)?/.exec(text)![0].length;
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

  function edges(path: string, file: Source) {
    const cached = graph.get(path);
    if (cached) return cached;
    const links: SkillReference[] = [];
    graph.set(path, links);
    if (!/\.md$/i.test(path)) return links;
    const first = new Map<string, Location>();
    const pattern =
      /(?<![!\\])\[[^\]\n]*\]\(\s*(?:<([^>]+)>|((?:[^()\s]|\([^()]*\))+))(?:\s+["'][^"']*["'])?\s*\)|(?<![\w$\\])\$([a-z][a-z0-9-]*)(?![\w-])/g;
    for (const { text, line, index } of prose(file)) {
      if (posix.basename(path) === "SKILL.md") compareLine(file, line, text, index);
      for (const match of text.matchAll(pattern)) {
        const name = match[3];
        const raw = match[1] ?? match[2];
        const point =
          index + match.index + (name ? 0 : match[0].indexOf(raw, match[0].indexOf("](") + 2));
        const source = locate(file, point);
        let ref: SkillReference;
        if (name) {
          const before = text.slice(0, match.index).trimEnd();
          if (
            before &&
            !/(?:^|\s)(?:use|call|run|invoke|with|or|and|usa|usar|ejecuta|invoca|con|o|y)$|[-*:,]$/i.test(
              before,
            )
          )
            continue;
          const target = names.get(name);
          if (target === undefined) continue;
          ref = target
            ? { kind: "mention", source, target, status: "resolved" }
            : { kind: "mention", source, status: "ambiguous" };
        } else {
          ref = { kind: "link", source, ...destination(path, raw, inventory, !!options.complete) };
        }
        references.push(ref);
        if (ref.status === "missing")
          warn(source, "skill.missing", "Local reference absent from the complete inventory.");
        if (ref.status === "ambiguous")
          warn(
            source,
            "skill.ambiguous",
            "Multiple skills have this name. Link to the intended file.",
          );
        if (ref.status !== "resolved") continue;
        const key = ref.target + (raw?.match(/[?#].*$/)?.[0] ?? "");
        const prior = first.get(key);
        if (prior) {
          ref.repeatedFrom = prior;
          warn(source, "skill.repeated", "Check whether this repeated reference is needed.");
        } else first.set(key, source);
        links.push(ref);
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
  return { skills, references, repetitions, diagnostics };
}
