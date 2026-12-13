import { basename, dirname } from "node:path";
import { isScalar, parseDocument } from "yaml";
import { add, locate, report, type Source, type Catalog } from "./catalog.ts";

export function isPromptFile(path: string) {
  return /(?:^|\/)\.agents\/prompts(?:\/[^/]+)?\.md$/.test(path);
}

export function markdown(file: Source, catalog: Catalog) {
  const { path, text } = file;
  if (isPromptFile(path)) return prompts(file, catalog);
  if (basename(path) === "AGENTS.md") {
    let start = 0;
    for (const { line, index } of lines(file)) {
      if (!index || !line.startsWith("## ")) continue;
      add(catalog, file, "instructions", "section@" + start, text.slice(start, index), start);
      start = index;
    }
    add(catalog, file, "instructions", "section@" + start, text.slice(start), start);
    return;
  }
  if (basename(path) !== "SKILL.md") {
    add(catalog, file, "instructions", "body", text, 0);
    return;
  }
  const header = /^---\r?\n([\s\S]*?)^---[ \t]*(?:\r?\n|$)/m.exec(text);
  if (!header || header.index !== 0) {
    report(catalog, locate(file, 0), "skill.header", "Expected YAML front matter.");
    return;
  }
  const meta = parseDocument(header[1]);
  const description = meta.get("description");
  const start = text.indexOf("\n") + 1;
  if (
    meta.errors.length ||
    typeof description !== "string" ||
    !description.trim() ||
    (dirname(path) !== "." && meta.get("name") !== basename(dirname(path)))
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
  let current: { id: string; start: number } | undefined;
  function finish(end: number) {
    if (!current) return;
    const { id, start } = current;
    const text = file.text.slice(start, end);
    if (!text.trim())
      report(catalog, locate(file, start), "prompt.empty", "Provide a prompt body.");
    add(catalog, file, "prompt", id, text, start, text.match(/\{\{[^}]+\}\}/g)?.length ?? 0);
  }
  for (const { line, index } of promptLines(file)) {
    if (!line.startsWith("## ")) continue;
    finish(index);
    const id = line.slice(3).trim();
    if (!id || ids.has(id))
      report(catalog, locate(file, index), "prompt.id", "Use a unique prompt heading.");
    ids.add(id);
    current = { id, start: Math.min(file.text.length, index + line.length + 1) };
  }
  finish(file.text.length);
  if (!current)
    report(catalog, locate(file, 0), "prompt.heading", "Add a level two heading for each prompt.");
}

export const atxHeading = /^( {0,3}(#{1,6})(?:[ \t]+|(?=\r?$)))([^\r]*)/;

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

export function* promptLines(file: Source) {
  const containers: ("quote" | number)[] = [];
  let fence = "";
  let paragraph = false;
  for (let index = 0, end = 0; index < file.text.length; index = end + 1) {
    end = file.text.indexOf("\n", index);
    if (end < 0) end = file.text.length;
    const line = file.text.slice(index, end);
    let content = line.replace(/\r$/, "");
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
        if (!content.startsWith(" ".repeat(container)) && content.trim()) break;
        content = content.slice(container);
      }
      matched++;
    }
    if (matched < containers.length) {
      const item = listPrefix.exec(content);
      if (
        paragraph &&
        content.trim() &&
        !quotePrefix.test(content) &&
        (!item || !interruptsParagraph(item, content)) &&
        !atxHeading.test(content) &&
        !thematicBreak.test(content) &&
        !fenceStart.test(content)
      ) {
        yield { line, index };
        continue;
      }
      containers.length = matched;
      fence = "";
      paragraph = false;
    }
    if (fence) {
      const closing = /^ {0,3}(~+|`+) *$/.exec(content)?.[1];
      if (closing?.startsWith(fence)) fence = "";
      continue;
    }
    while (true) {
      const quote = quotePrefix.exec(content);
      const item = thematicBreak.test(content) ? null : listPrefix.exec(content);
      if (quote) {
        containers.push("quote");
        content = content.slice(quote[0].length);
      } else if (item && (!paragraph || interruptsParagraph(item, content))) {
        const indent =
          item[0].length - item[2].length +
          (item[2].length > 0 && item[2].length <= 4 ? item[2].length : 1);
        containers.push(indent);
        content = content.slice(indent);
      } else break;
      paragraph = false;
    }
    fence = fenceStart.exec(content)?.[1] ?? "";
    if (fence) {
      paragraph = false;
      continue;
    }
    if (!paragraph && content.startsWith("    ")) continue;
    const setext: boolean = paragraph && /^ {0,3}(?:=+|-+) *$/.test(content);
    paragraph =
      Boolean(content.trim()) &&
      !atxHeading.test(content) &&
      !thematicBreak.test(content) &&
      !setext;
    yield { line, index };
  }
}

export function* lines(file: Source, { skipComments = false } = {}) {
  let fence = "";
  let comment = false;
  for (const { 0: line, index } of file.text.matchAll(/^[^\n]+/gm)) {
    const marker = comment ? undefined : /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1];
    if (marker && !fence) {
      fence = marker;
      continue;
    }
    if (fence) {
      if (marker?.startsWith(fence) && line.trim() === marker) fence = "";
      continue;
    }
    if (skipComments && (comment || line.includes("<!--"))) {
      const visibleHeading = !comment && atxHeading.test(line);
      const open = line.lastIndexOf("<!--");
      const close = line.lastIndexOf("-->");
      if (open !== close) comment = open > close;
      if (visibleHeading) {
        yield { line: line.replace(/<!--.*?(?:-->|$)/g, (span) => " ".repeat(span.length)), index };
      }
      continue;
    }
    yield { line, index };
  }
}
