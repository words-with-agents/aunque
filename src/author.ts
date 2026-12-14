import { posix } from "node:path";
import { locate, report, type Catalog, type Entry, type Location, type Source } from "./catalog.ts";
import { hasLiteralSource, trackSource } from "./source-mapping.ts";
import { isPromptFile, markdown, promptLines } from "./markdown.ts";

type Scalar = "string" | "number" | "boolean";

export interface AuthoredPrompt extends Entry {
  inputs: Record<string, Scalar>;
  origins: { start: number; end: number; source: Location }[];
}

type Part = { source: Location } & (
  | { text: string; input?: { name: string; type: Scalar } }
  | { target: string; newline: string }
);

function parse(entry: Entry, catalog: Catalog) {
  const { path } = entry.source;
  const file = { path, text: entry.text };
  const parts: Part[] = [];
  const root = path.slice(0, path.lastIndexOf(".agents/") + ".agents/".length);
  let start = 0;
  let lineNumber = entry.source.line;
  let lineStart = 0;
  let nextBreak = entry.text.indexOf("\n");
  function location(offset: number) {
    while (nextBreak >= 0 && nextBreak < offset) {
      lineNumber++;
      lineStart = nextBreak + 1;
      nextBreak = entry.text.indexOf("\n", lineStart);
    }
    return { path, line: lineNumber, column: offset - lineStart + 1 };
  }
  function literal(end: number) {
    if (start < end) parts.push({ source: location(start), text: entry.text.slice(start, end) });
  }
  for (const { line, index } of promptLines(file)) {
    const include = /^ {0,3}@((?:\.\.?\/[^#]+)?)(#.+)/.exec(line);
    if (include) {
      literal(index);
      const target = include[1] ? posix.join(posix.dirname(path), include[1]) : path;
      if (target !== root + "prompts.md" && posix.dirname(target) !== root + "prompts") {
        report(
          catalog,
          location(index),
          "prompt.reference",
          "Reference this project's prompt files.",
        );
        return parts;
      }
      const newline = line.endsWith("\r") ? "\r\n" : "\n";
      start = index + line.length;
      const terminated = entry.text[start] === "\n";
      if (terminated) start++;
      parts.push({
        target: target + include[2].trim(),
        source: location(index),
        newline: terminated ? newline : "",
      });
      continue;
    }
    if (/^ {0,3}@(?:#|\.\.?\/)/.test(line)) {
      report(catalog, location(index), "prompt.reference", "Supply the prompt heading after #.");
      return parts;
    }
    const prose = line.replace(/(?<!`)(`+)(?!`).*?(?<!`)\1(?!`)/g, (code) =>
      " ".repeat(code.length),
    );
    for (const slot of prose.matchAll(/\{\{([^{}]*)(?:\}\}|(?=[{}]|$))/g)) {
      const offset = index + slot.index;
      literal(offset);
      const source = location(offset);
      const match = /^data\.([a-zA-Z][a-zA-Z0-9]*)(?:\s*:\s*(string|number|boolean))?$/.exec(
        slot[1].trim(),
      );
      if (
        !match ||
        !slot[0].endsWith("}}") ||
        ["prototype", "constructor"].includes(match[1])
      ) {
        report(
          catalog,
          source,
          "prompt.slot",
          "Use a scalar binding name with ASCII letters and digits, starting with a letter.",
        );
        return parts;
      }
      const name = match[1];
      const type = match[2] === "number" || match[2] === "boolean" ? match[2] : "string";
      parts.push({ source, text: "{{ data." + name + " }}", input: { name, type } });
      start = offset + slot[0].length;
    }
  }
  literal(entry.text.length);
  return parts;
}

export function compilePrompts(files: readonly Source[]) {
  const catalog: Catalog = { entries: [], diagnostics: [] };
  const paths = new Set<string>();
  for (const file of files) {
    const path = posix.normalize(file.path.replaceAll("\\", "/"));
    if (!isPromptFile(path)) continue;
    if (path.includes("#"))
      report(catalog, locate(file, 0), "prompt.path", "Reserve # for the prompt heading.");
    if (paths.has(path))
      report(catalog, locate(file, 0), "prompt.duplicate", "Pass a prompt file only once.");
    paths.add(path);
    markdown({ path, text: file.text }, catalog);
  }
  const definitions = new Map(catalog.entries.map((e) => [e.id, parse(e, catalog)]));
  const prompts: AuthoredPrompt[] = [];
  // Bound both the depth of a chain and the total size of a repeated expansion.
  let visits = 65536,
    remaining = 4 * 1024 * 1024;
  for (const entry of catalog.entries) {
    if (catalog.diagnostics.length) break;
    const prompt: AuthoredPrompt = {
      ...entry,
      text: "",
      inputs: Object.create(null),
      holes: 0,
      origins: [],
    };
    const stack = new Set<string>();
    function append(text: string, source: Location) {
      remaining -= text.length;
      if (remaining < 0)
        return report(catalog, source, "prompt.limit", "Reduce expanded prompt size.");
      const start = prompt.text.length;
      prompt.text += text;
      prompt.origins.push({ source, start, end: prompt.text.length });
    }
    function expand(id: string, source: Location) {
      const parts = definitions.get(id);
      if (!parts) return report(catalog, source, "prompt.missing", "Supply the referenced prompt.");
      if (stack.has(id))
        return report(catalog, source, "prompt.cycle", "Break the reference cycle.");
      if (stack.size >= 32)
        return report(catalog, source, "prompt.limit", "Shorten the reference chain.");
      stack.add(id);
      for (const part of parts) {
        if (catalog.diagnostics.length) return;
        if (--visits < 0)
          return report(catalog, part.source, "prompt.limit", "Reduce repeated fragments.");
        if ("target" in part) {
          expand(part.target, part.source);
          if (catalog.diagnostics.length) return;
          if (part.newline && !prompt.text.endsWith("\n")) append(part.newline, part.source);
        } else {
          if (part.input) {
            const prior = prompt.inputs[part.input.name];
            if (prior && prior !== part.input.type)
              return report(
                catalog,
                part.source,
                "prompt.type",
                "Use one type per input in a composed prompt.",
              );
            prompt.holes++;
            prompt.inputs[part.input.name] = part.input.type;
          }
          append(part.text, part.source);
        }
      }
      stack.delete(id);
    }
    expand(entry.id, entry.source);
    const [origin, extra] = prompt.origins;
    trackSource(
      prompt,
      !!origin &&
        !extra &&
        origin.source.path === entry.source.path &&
        origin.source.line === entry.source.line &&
        origin.source.column === entry.source.column &&
        prompt.text === entry.text &&
        hasLiteralSource(entry),
    );
    prompts.push(prompt);
  }
  const { diagnostics } = catalog;
  if (diagnostics.length) return { prompts: [], diagnostics, types: "" };
  const rows = prompts.map(({ id, inputs }) => {
    const fields = Object.entries(inputs).map(([name, type]) => JSON.stringify(name) + ": " + type);
    const shape = fields.length ? "{ " + fields.join("; ") + " }" : "Record<string, never>";
    return "  " + JSON.stringify(id) + ": " + shape;
  });
  const types = "export interface PromptInputs {\n" + rows.join("\n") + "\n}\n";
  return { prompts, diagnostics, types };
}

/** Pass ViteHub's renderMarkdownTemplate as the renderer. Only declared data reaches it. */
export function renderPrompt(
  prompt: AuthoredPrompt,
  data: Record<string, unknown>,
  render: (template: string, options: { data: Record<string, unknown> }) => Promise<string>,
) {
  const values: Record<string, unknown> = Object.create(null);
  for (const [name, type] of Object.entries(prompt.inputs)) {
    const value = Object.getOwnPropertyDescriptor(data, name)?.value;
    if (typeof value !== type || (type === "number" && !Number.isFinite(value)))
      throw new TypeError("Provide the declared scalar values for this prompt.");
    values[name] = value;
  }
  return render(prompt.text, { data: values });
}
