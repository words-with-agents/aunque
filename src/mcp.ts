import { lines } from "./markdown.ts";
import { normalizeToolList, walkSchema, type McpToolList } from "is-mcp-ok";
import { parseTree, findNodeAtLocation, type ParseError } from "jsonc-parser";
import { add, locate, report, type Source, type Catalog, type Location } from "./catalog.ts";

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

export function capture(file: Source, catalog: Catalog): Server | undefined {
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
          if (/^\/properties\/[^/]+$/.test(pointer)) requiredDocs.set(label, pos);
        }
      }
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
