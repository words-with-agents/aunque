import { posix } from "node:path";
import { loadYaml } from "./parsers.ts";
import { add, locate, report, type Source, type Catalog, type Entry, type Location } from "./catalog.ts";

export const projectGuide = /^(?:AGENTS|CLAUDE|CONTRIBUTING)\.md$/;

function hasHtmlMarkup(text: string) {
  return /<(?:\/?[a-z][\w:-]*(?=[\s/>])|!(?!--)|\?)/i.test(text);
}

type FenceRange = { start: number; end: number };

// Offsets must not decrease, so each character is searched once.
function hiddenMarkup({ text }: Pick<Source, "text">) {
  let offset = 0;
  let html = false;
  let comment = false;
  function before(end: number) {
    const part = text.slice(offset, end);
    offset = end;
    html ||= hasHtmlMarkup(part);
    const open = part.lastIndexOf("<!--");
    const close = part.lastIndexOf("-->");
    if (open !== close) comment = open > close;
    return html || comment;
  }
  function skipFence({ start, end }: FenceRange) {
    before(start);
    if (!comment) offset = end;
  }
  return { before, skipFence };
}

export function hasHiddenMarkupBefore(
  file: Pick<Source, "text">,
  end: number,
  fences: readonly FenceRange[],
) {
  const markup = hiddenMarkup(file);
  for (const fence of fences) {
    if (fence.end > end) break;
    markup.skipFence(fence);
  }
  return markup.before(end);
}

export function isPromptFile(path: string) {
  return /(?:^|\/)\.agents\/prompts(?:\/[^/]+)?\.md$/.test(
    posix.normalize(path.replaceAll("\\", "/")),
  );
}

export function markdown(file: Source, catalog: Catalog) {
  const { text } = file;
  const path = posix.normalize(file.path.replaceAll("\\", "/"));
  if (isPromptFile(path)) return prompts(file, catalog);
  if (posix.basename(path) === "AGENTS.md") {
    let start = 0;
    let active: Entry["enclosingProhibition"];
    let enclosing: Entry["enclosingProhibition"];
    function section(end: number) {
      add(catalog, file, "instructions", "section@" + start, text.slice(start, end), start);
      if (enclosing) catalog.entries.at(-1)!.enclosingProhibition = enclosing;
    }
    for (const { line, index, listItems, headingOffset } of promptLines(file, { prose: true })) {
      if (headingOffset === undefined || listItems?.length) continue;
      const heading = atxHeading.exec(line.slice(headingOffset));
      if (!heading) continue;
      const depth = heading[2].length;
      if (index && line.startsWith("## ")) {
        section(index);
        start = index;
        enclosing = active;
      }
      if (depth === 1)
        active = prohibitionHeading(
          active,
          depth,
          atxTitle(heading[3]),
          () => locate(file, index + headingOffset + heading[1].length),
        );
    }
    section(text.length);
    return;
  }
  if (posix.basename(path) !== "SKILL.md") {
    add(catalog, file, "instructions", "body", text, 0);
    return;
  }
  const header = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
  if (!header || header.index !== 0) {
    report(catalog, locate(file, 0), "skill.header", "Expected YAML front matter.");
    return;
  }
  const { isScalar, parseDocument } = loadYaml();
  const meta = parseDocument(header[1]);
  const description = meta.get("description");
  const start = text.indexOf("\n") + 1;
  if (
    meta.errors.length ||
    typeof description !== "string" ||
    !description.trim() ||
    (posix.dirname(path) !== "." && meta.get("name") !== posix.basename(posix.dirname(path)))
  ) {
    report(
      catalog,
      locate(file, start),
      "skill.header",
      "Check the skill name, folder and description.",
    );
  }
  if (typeof description === "string") {
    const node = meta.get("description", true);
    add(
      catalog,
      file,
      "skill",
      "description",
      description,
      start + (isScalar(node) ? (node.range?.[0] ?? 0) : 0),
    );
  }
  add(catalog, file, "skill", "body", text.slice(header[0].length), header[0].length);
}

function prompts(file: Source, catalog: Catalog) {
  const ids = new Set<string>();
  const markup = hiddenMarkup(file);
  let current: { id: string; start: number; hidden: boolean } | undefined;
  function finish(end: number) {
    if (!current) return;
    const { id, start, hidden } = current;
    const text = file.text.slice(start, end);
    if (!text.trim())
      report(catalog, locate(file, start), "prompt.empty", "Provide a prompt body.");
    const holes = text.match(/\{\{[^}]+\}\}/g)?.length ?? 0;
    const entry = add(catalog, file, "prompt", id, text, start, holes);
    if (hidden) entry.htmlBeforeStart = true;
  }
  for (const { line, index } of promptLines(file, { closedFence: markup.skipFence })) {
    if (!line.startsWith("## ")) continue;
    finish(index);
    const id = line.slice(3).trim();
    if (!id || ids.has(id))
      report(catalog, locate(file, index), "prompt.id", "Use a unique prompt heading.");
    ids.add(id);
    const start = Math.min(file.text.length, index + line.length + 1);
    current = { id, start, hidden: markup.before(start) };
  }
  finish(file.text.length);
  if (!current)
    report(catalog, locate(file, 0), "prompt.heading", "Add a level two heading for each prompt.");
}

export const atxHeading = /^( {0,3}(#{1,6})(?:[ \t]+|(?=\r?$)))([^\r]*)/;

export function atxTitle(title: string) {
  return title.replace(/(?:^|[ \t]+)#+[ \t]*$/, "").trimEnd();
}

export function prohibitionHeading(
  active: Entry["enclosingProhibition"],
  depth: number,
  title: string,
  source: () => Location,
) {
  if (active && depth > active.depth) return active;
  if (/^do\s+not:?$/i.test(title.replaceAll("**", "").trim())) return { depth, source: source() };
}

const quotePrefix = /^ {0,3}> ?/;
const listPrefix = /^ {0,3}([-+*]|\d{1,9}[.)])( +|$)/;
const thematicBreak = /^ {0,3}(?:(?:\* *){3,}|(?:- *){3,}|(?:_ *){3,})$/;
const fenceStart = /^ {0,3}(~{3,}|`{3,}(?!`)(?=[^`]*$))/;

function interruptsParagraph(item: RegExpExecArray, content: string) {
  return (
    (item[1].length === 1 || /^1[.)]$/.test(item[1])) &&
    Boolean(content.slice(item[0].length).trim())
  );
}

export interface MarkdownLine {
  line: string;
  index: number;
  headingOffset?: number;
  setextUnderline?: "#" | "##";
  followsFence?: boolean;
  listItems?: number[];
  explicitListDepth?: number;
}

type Container = "quote" | { indent: number; start: number };

export function* promptLines(
  file: Pick<Source, "text">,
  { prose = false, inlineComments = false, closedFence }: {
    prose?: boolean;
    inlineComments?: boolean;
    closedFence?: (range: FenceRange) => void;
  } = {},
): Generator<MarkdownLine> {
  let containers: Container[] = [];
  let fence = "";
  let fenceOffset = 0;
  let followsFence = false;
  let paragraph = false;
  const withoutComments = inlineComments ? inlineCommentFilter() : commentFilter();
  function row(
    line: string,
    index: number,
    headingOffset?: number,
    explicitListDepth?: number,
  ): MarkdownLine {
    const result = prose
      ? {
          line,
          index,
          headingOffset,
          listItems: containers.flatMap((item) => (item === "quote" ? [] : [item.start])),
          explicitListDepth,
          followsFence,
        }
      : { line, index };
    followsFence = false;
    return result;
  }
  const itemPrefix = prose ? /^ {0,3}([-+*•]|\d+[.)])( +|$)/ : listPrefix;
  for (let index = 0, end = 0; index < file.text.length; index = end + 1) {
    end = file.text.indexOf("\n", index);
    if (end < 0) end = file.text.length;
    let line = file.text.slice(index, end);
    let content = line;
    const inComment = prose && withoutComments.active;
    if (inComment) {
      const visible = withoutComments.filter(line);
      if (visible === undefined) continue;
      content = /^[ \t]*/.exec(line)![0] + visible.trimStart();
      line = visible;
    }
    const saved: { containers: Container[]; paragraph: boolean } | undefined = prose && line.includes("<!--")
      ? { containers: [...containers], paragraph }
      : undefined;
    content = content.replace(/\r$/, "");
    if (content.includes("\t")) {
      const runs = content.split("\t");
      content = runs
        .map((run, offset) =>
          offset === runs.length - 1 ? run : run + " ".repeat(4 - (run.length % 4)),
        )
        .join("");
    }
    let matched = 0;
    for (const container of containers) {
      if (container === "quote") {
        const prefix = quotePrefix.exec(content);
        if (!prefix) break;
        content = content.slice(prefix[0].length);
      } else {
        if (!content.startsWith(" ".repeat(container.indent)) && content.trim()) break;
        content = content.slice(container.indent);
      }
      matched++;
    }
    if (matched < containers.length) {
      const item = itemPrefix.exec(content);
      if (
        paragraph &&
        (!prose || containers[0] !== "quote") &&
        content.trim() &&
        !quotePrefix.test(content) &&
        (!item || (!prose && !interruptsParagraph(item, content))) &&
        !atxHeading.test(content) &&
        !thematicBreak.test(content) &&
        !fenceStart.test(content)
      ) {
        if (!prose || (!containers.includes("quote") && !content.startsWith("    "))) {
          const visible = prose && !inComment ? withoutComments.filter(line) : line;
          if (visible !== undefined) yield row(visible, index, undefined, matched);
        }
        continue;
      }
      containers.length = matched;
      if (fence) closedFence?.({ start: fenceOffset, end: index });
      fence = "";
      paragraph = false;
    }
    if (fence) {
      const closing = /^ {0,3}(~+|`+) *$/.exec(content)?.[1];
      if (closing?.startsWith(fence)) {
        closedFence?.({ start: fenceOffset, end });
        fence = "";
        followsFence = true;
      }
      continue;
    }
    while (true) {
      const quote = quotePrefix.exec(content);
      const item = thematicBreak.test(content) ? null : itemPrefix.exec(content);
      if (quote) {
        containers.push("quote");
        content = content.slice(quote[0].length);
      } else if (item && (prose || !paragraph || interruptsParagraph(item, content))) {
        const indent =
          item[0].length - item[2].length +
          (item[2].length > 0 && item[2].length <= 4 ? item[2].length : 1);
        containers.push({ indent, start: index });
        content = content.slice(indent);
      } else break;
      paragraph = false;
    }
    fence = fenceStart.exec(content)?.[1] ?? "";
    if (fence) {
      fenceOffset = index;
      paragraph = false;
      continue;
    }
    if ((!paragraph || prose) && content.startsWith("    ")) continue;
    const heading = atxHeading.test(content);
    const headingOffset = heading ? line.indexOf("#") : undefined;
    if (prose && !inComment && !containers.includes("quote")) {
      const visible = withoutComments.filter(line, heading);
      if (visible === undefined) {
        if (saved) ({ containers, paragraph } = saved);
        continue;
      }
      line = visible;
    }
    const setext: false | RegExpExecArray | null = paragraph && /^ {0,3}(=+|-+) *$/.exec(content);
    paragraph =
      Boolean(content.trim()) &&
      !heading &&
      !thematicBreak.test(content) &&
      !setext;
    if (!prose || !containers.includes("quote")) {
      const current = row(line, index, headingOffset);
      if (prose && setext) current.setextUnderline = setext[1][0] === "=" ? "#" : "##";
      yield current;
    }
  }
}

export function inlineCommentFilter() {
  return {
    active: false,
    filter(line: string) {
      if (!this.active && !line.includes("<!--")) return line;
      const tokens = /\\[\\<`]|(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)|<!--/g;
      let visible = "";
      let offset = 0;
      while (offset < line.length) {
        if (!this.active) {
          tokens.lastIndex = offset;
          let opening = tokens.exec(line);
          while (opening && opening[0] !== "<!--") opening = tokens.exec(line);
          if (!opening) break;
          visible += line.slice(offset, opening.index);
          offset = opening.index;
        }
        const close = line.indexOf("-->", this.active ? offset : offset + 4);
        this.active = close < 0;
        const end = this.active ? line.length : close + 3;
        visible += " ".repeat(end - offset);
        offset = end;
      }
      visible += line.slice(offset);
      return visible.trim() ? visible : undefined;
    },
  };
}

function commentFilter() {
  return {
    active: false,
    filter(line: string, heading = atxHeading.test(line)) {
      if (!this.active && !line.includes("<!--")) return line;
      const visibleHeading = !this.active && heading;
      const open = line.lastIndexOf("<!--");
      const close = line.lastIndexOf("-->");
      if (open !== close) this.active = open > close;
      if (visibleHeading)
        return line.replace(/<!--[^\r\n]*?(?:-->|(?=\r?$))/g, (hidden) => " ".repeat(hidden.length));
    },
  };
}

export function* lines(file: Source, { skipComments = false } = {}) {
  let fence = "";
  const withoutComments = commentFilter();
  for (const { 0: line, index } of file.text.matchAll(/^[^\n]+/gm)) {
    if (skipComments && withoutComments.active) {
      withoutComments.filter(line);
      continue;
    }
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) {
      fence = marker;
      continue;
    }
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      continue;
    }
    const visible = skipComments ? withoutComments.filter(line) : line;
    if (visible !== undefined) yield { line: visible, index };
  }
}
