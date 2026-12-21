import { createRequire } from "node:module";
import type * as isMcpOkTypes from "is-mcp-ok";
import type * as jsoncTypes from "jsonc-parser";
import { proseSentences } from "./clauses.ts";
import { promptContext } from "./context.ts";
import { lines } from "./markdown.ts";
import type { McpToolList } from "is-mcp-ok";
import type { ParseError } from "jsonc-parser";
import { add, locate, report, type Source, type Catalog, type Location } from "./catalog.ts";

const require = createRequire(import.meta.url);
let isMcpOkMod: typeof isMcpOkTypes | undefined;
let jsoncMod: typeof jsoncTypes | undefined;
function loadIsMcpOk(): typeof isMcpOkTypes {
  return (isMcpOkMod ??= require("is-mcp-ok"));
}
function loadJsonc(): typeof jsoncTypes {
  return (jsoncMod ??= require("jsonc-parser"));
}

type Fields = Map<string, Location>;
interface Tool {
  source: Location;
  fields: Fields;
  requiredDocs: Fields;
}
interface Server {
  name: string;
  source: Location;
  tools: Map<string, Tool>;
}

function pointerParts(pointer: string) {
  return pointer
    .split("/")
    .slice(1)
    .map((s) => s.replaceAll("~1", "/").replaceAll("~0", "~"));
}

function appendRow(chunk: { line: string; index: number }, row: { line: string; index: number }) {
  chunk.line = chunk.line.padEnd(row.index - chunk.index) + row.line;
}

function* contractGroups(text: string) {
  const { passages } = promptContext({
    id: "mcp",
    kind: "mcp",
    text,
    holes: 0,
    source: { path: "", line: 1, column: 1 },
  });
  const optional = new Set<string>();
  const rows = [...passages.values()];
  for (let start = 0, end; start < rows.length; start = end) {
    end = start + 1;
    while (rows[end]?.continues) end++;
    const { scope, heading, introducesList, guards, header } = rows[start];
    if (
      (scope.parent && optional.has(scope.parent)) ||
      ((heading || introducesList) && /\boptional\b/i.test(scope.text))
    )
      optional.add(scope.id);
    if (header || guards.length || optional.has(scope.id)) continue;
    yield rows.slice(start, end);
  }
}

function* contractPassages(text: string) {
  for (const [first, ...rest] of contractGroups(text)) {
    const chunk = { line: first.line, index: first.index, list: first.list };
    for (const row of rest) appendRow(chunk, row);
    yield chunk;
  }
}

const guarded = /\b(if|when|unless|may|might|never|not|examples?)\b|n['’]t\b/i;
const fieldLabel = /\b(?:optional|fields?|values?|parameters?|arguments?|modes?)\b|\boptions?:/i;

function* toolMentions(text: string) {
  for (const { line, list, index } of contractPassages(text)) {
    let first = true;
    for (const { text: sentence, start } of proseSentences(line)) {
      const menuCandidate = list && first;
      first = false;
      if (guarded.test(sentence)) continue;
      const source = text.slice(index + start, index + start + sentence.length);
      const menu =
        menuCandidate &&
        /^[^`]+:\s*`[\w.-]+`(?:\s*(?:,\s*(?:(?:and|or)\s+)?|(?:and|or)\s+)`[\w.-]+`)*/i.exec(source);
      const field = fieldLabel.test(sentence);
      for (const match of source.matchAll(/(?<!`)`([\w.-]+)`(?!`)/g)) {
        const name = match[1];
        const before = sentence.slice(0, match.index);
        const action = /^(?:list|get|search|create|read|fetch|find|update|delete)[-_]/i.test(name);
        if (
          /\b(?:call|invoke)\s+(?:the tool\s+)?$/i.test(before) ||
          (!field && action && ((menu && match.index < menu[0].length) || /\buse\s+$/i.test(before)))
        )
          yield { name, at: index + start + match.index + 1 };
      }
    }
  }
}

// Docstring arguments are indented like Markdown code. Only inspect them after a prose heading.
function* defaultPassages(text: string, field?: string) {
  if (field) {
    for (const { line, index } of contractPassages(text)) yield { line, index, name: field };
    return;
  }
  const heads = new Set<number>();
  for (const group of contractGroups(text))
    for (const { line, index } of group)
      if (/^(Args|Arguments|Parameters):$/.test(line)) heads.add(index);
  let args = false;
  let indent: string | undefined;
  let nested: string | undefined;
  let entry: { line: string; index: number; name: string } | undefined;
  for (const { line, index } of lines({ path: "", text }, { skipComments: true })) {
    if (!line.trim()) continue;
    if (/^\S/.test(line)) {
      if (entry) yield entry;
      entry = undefined;
      indent = nested = undefined;
      args = heads.has(index);
      continue;
    }
    if (!args) continue;
    const padding = /^[ \t]+/.exec(line)?.[0];
    if (!padding) continue;
    if (nested && padding !== nested && padding.startsWith(nested)) continue;
    nested = undefined;
    const label = /^[ \t]+(\w+)(?:[ \t]*\([^)]+\))?:/.exec(line);
    if (label && (indent === undefined || padding === indent)) {
      if (entry) yield entry;
      indent = padding;
      entry = { line: line.slice(label[0].length), index: index + label[0].length, name: label[1] };
    } else if (entry && indent && padding !== indent && padding.startsWith(indent)) {
      if (label && /^examples?$/i.test(label[1])) nested = padding;
      else appendRow(entry, { line, index });
    }
  }
  if (entry) yield entry;
}

function* defaultClaims(text: string, field?: string) {
  for (const { line, index, name } of defaultPassages(text, field)) {
    for (const { text: sentence, start } of proseSentences(line)) {
      if (guarded.test(sentence)) continue;
      const match =
        /(?:^|[(:]\s*)(?:default:|defaults to)\s+(true|false|-?\d+(?:\.\d+)?)\)?[.;]?\s*$/di.exec(sentence);
      if (!match?.indices?.[1]) continue;
      const raw = match[1];
      const value = /^(true|false)$/i.test(raw) ? raw.toLowerCase() === "true" : Number(raw);
      yield { name, value, at: index + start + match.indices[1][0] };
    }
  }
}

export function capture(file: Source, catalog: Catalog): Server | undefined {
  const { normalizeToolList, walkSchema } = loadIsMcpOk();
  const { parseTree, findNodeAtLocation } = loadJsonc();
  const errors: ParseError[] = [];
  const root = parseTree(file.text, errors, { disallowComments: true });
  let list: McpToolList;
  try {
    list = normalizeToolList(JSON.parse(file.text));
  } catch {
    report(
      catalog,
      locate(file, errors[0]?.offset ?? 0),
      "mcp.capture",
      "Expected a saved MCP tools/list response.",
    );
    return;
  }
  if (!root || errors.length) {
    report(catalog, locate(file, errors[0]?.offset ?? 0), "mcp.capture", "Invalid JSON.");
    return;
  }
  function offset(path: string) {
    let node = root;
    for (const part of pointerParts(path)) {
      if (!node) break;
      node = findNodeAtLocation(node, [node.type === "array" ? Number(part) : part]);
    }
    return node?.offset;
  }
  // JSON escapes consume one decoded UTF-16 code unit but two or six source characters.
  function position(pointer: string, at: number) {
    let cursor = offset(pointer)! + 1;
    for (let i = 0; i < at; i++) {
      if (file.text[cursor] === "\\") cursor += file.text[cursor + 1] === "u" ? 6 : 2;
      else cursor++;
    }
    return locate(file, cursor);
  }
  function checkDefaults(
    pointer: string,
    text: unknown,
    defaults: Map<string, number | boolean>,
    field?: string,
  ) {
    if (!defaults.size || typeof text !== "string") return;
    for (const { name, value, at } of defaultClaims(text, field)) {
      const expected = defaults.get(name);
      if (expected !== undefined && expected !== value)
        report(
          catalog,
          position(pointer, at),
          "mcp.defaultMismatch",
          "The documented default differs from the input schema. Check which value applies.",
          "warning",
        );
    }
  }
  function collect(
    path: string,
    object: Record<string, unknown> | undefined,
    keys = ["title", "description"],
  ) {
    for (const key of keys) {
      const value = object?.[key];
      const pointer = path + "/" + key;
      const start = offset(pointer);
      if (typeof value === "string" && start !== undefined)
        add(catalog, file, "mcp", pointer, value, start + 1);
    }
  }
  const info = list.initialize?.serverInfo;
  collect("/initialize", list.initialize && { ...list.initialize }, ["instructions"]);
  collect("/initialize/serverInfo", info);
  const tools = new Map<string, Tool>();
  const base =
    root.type === "array" ? "" : offset("/tools") === undefined ? "/result/tools" : "/tools";
  for (const [i, tool] of list.tools.entries()) {
    const path = base + "/" + i;
    const source = locate(file, offset(path + "/name")!);
    if (tools.has(tool.name)) report(catalog, source, "mcp.duplicate", "Duplicate tool name.");
    const fields: Fields = new Map();
    const defaults = new Map<string, number | boolean>();
    const requiredDocs: Fields = new Map();
    tools.set(tool.name, { source, fields, requiredDocs });
    collect(path, tool);
    collect(path + "/annotations", tool.annotations, ["title"]);
    for (const key of ["inputSchema", "outputSchema"] as const) {
      const schemaPath = path + "/" + key;
      for (const { schema, pointer, label } of walkSchema(tool[key])) {
        const p = schemaPath + pointer;
        collect(p, schema);
        const ref = schema.$ref;
        if (
          typeof ref === "string" &&
          ref !== "#" &&
          (!ref.startsWith("#/") || offset(schemaPath + ref.slice(1)) === undefined)
        )
          report(
            catalog,
            locate(file, offset(p + "/$ref")!),
            "mcp.reference",
            "Cannot resolve this schema reference locally.",
            "warning",
          );
        if (key === "inputSchema" && label) {
          const pos = locate(file, offset(p)!);
          fields.set(label, pos);
          if (/^\/properties\/[^/]+$/.test(pointer)) {
            requiredDocs.set(label, pos);
            if (typeof schema.default === "number" || typeof schema.default === "boolean") {
              defaults.set(label, schema.default);
              checkDefaults(p + "/description", schema.description, defaults, label);
            }
          }
        }
      }
    }
    checkDefaults(path + "/description", tool.description, defaults);
  }
  const instructions = list.initialize?.instructions;
  if (instructions && offset("/nextCursor") === undefined) {
    for (const { name, at } of toolMentions(instructions)) {
      if (!tools.has(name))
        report(
          catalog,
          position("/initialize/instructions", at),
          "mcp.unavailableTool",
          "Check the instruction against the tools visible in this capture.",
          "warning",
        );
    }
  }
  return { name: info?.name ?? "", tools, source: locate(file, 0) };
}

export function document(file: Source, catalog: Catalog): Server {
  const tools = new Map<string, Tool>();
  let name = "";
  let tool: Tool | undefined;
  let inputs = false;
  let section = "";
  let part: { key: string; start: number } | undefined;
  function flush(end: number) {
    if (!part) return;
    const text = file.text.slice(part.start, end).trimEnd();
    if (!text.trim())
      report(catalog, locate(file, part.start), "mcp.empty", "Provide a description.");
    add(catalog, file, "mcp-doc", part.key, text, part.start);
    part = undefined;
  }
  for (const { line, index } of lines(file)) {
    if (line.startsWith("# ")) name = line.slice(2).trim();
    if (line.startsWith("## ")) {
      flush(index);
      const key = line.slice(3).trim();
      section = encodeURIComponent(key);
      part = { key: section, start: Math.min(file.text.length, index + line.length + 1) };
      const source = locate(file, index + 3);
      if (tools.has(key)) report(catalog, source, "mcp.duplicate", "Duplicate tool heading.");
      tool = { source, fields: new Map(), requiredDocs: new Map() };
      tools.set(key, tool);
      inputs = false;
    }
    if (line.trim() === "### Inputs") {
      flush(index);
      inputs = true;
    }
    const field = /^- `([^`]+)`/.exec(line)?.[1];
    if (tool && inputs && field) {
      flush(index);
      const prefix = /^- `[^`]+`[ \t]*/.exec(line)![0];
      part = { key: section + "/" + encodeURIComponent(field), start: index + prefix.length };
      const source = locate(file, index + 3);
      if (tool.fields.has(field)) report(catalog, source, "mcp.duplicate", "Duplicate input.");
      tool.fields.set(field, source);
    }
  }
  flush(file.text.length);
  if (!name || !tools.size)
    report(
      catalog,
      locate(file, 0),
      "mcp.document",
      "Expected a server heading and tool sections.",
    );
  return { name, tools, source: locate(file, 0) };
}

export function compare(catalog: Catalog, doc: Server, servers: Server[]) {
  if (!servers.length) return;
  const matching = servers.filter((s) => s.name === doc.name || (!s.name && servers.length === 1));
  if (matching.length !== 1)
    return report(catalog, doc.source, "mcp.server", "Expected one matching MCP capture.");
  const server = matching[0];
  for (const [name, section] of doc.tools) {
    const tool = server.tools.get(name);
    if (!tool) {
      report(catalog, section.source, "mcp.unknownTool", "No matching tool in the capture.");
      continue;
    }
    for (const [key, pos] of section.fields)
      if (!tool.fields.has(key))
        report(catalog, pos, "mcp.unknownInput", "No matching input in the schema.");
    for (const [key, pos] of tool.requiredDocs)
      if (!section.fields.has(key))
        report(catalog, pos, "mcp.missingInput", "Document this input in the tool section.");
  }
  for (const [name, tool] of server.tools)
    if (!doc.tools.has(name))
      report(catalog, tool.source, "mcp.missingTool", "Add a section for this tool.");
}
