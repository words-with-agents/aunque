import { readFile, realpath, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join, posix } from "node:path";
import { compilePrompts } from "./author.ts";
import type { Catalog, Source } from "./catalog.ts";
import { doctor, type DoctorOptions } from "./doctor.ts";
import { document } from "./mcp.ts";

const specifier = "virtual:agent-prompts";
const moduleId = "\0" + specifier;

export interface PromptPluginOptions {
  files: readonly string[];
  doctor?: DoctorOptions;
}

interface LoadContext {
  environment: { config: { consumer: string } };
  addWatchFile(path: string): void;
}

interface WatchContext {
  environment: {
    config: { consumer: string };
    moduleGraph?: { onFileChange(file: string): void };
  };
}

function toolCopy(files: Source[]) {
  const catalog: Catalog = { entries: [], diagnostics: [] };
  for (const file of files) if (file.path === ".agents/mcp.md") document(file, catalog);
  const tools = new Map<string, { description: string; inputs: Record<string, string> }>();
  for (const entry of catalog.entries) {
    const [tool, field] = entry.id.split("#")[1].split("/").map(decodeURIComponent);
    if (field === undefined)
      tools.set(tool, { description: entry.text, inputs: Object.create(null) });
    else tools.get(tool)!.inputs[field] = entry.text;
  }
  return Object.fromEntries(tools);
}

export function promptPlugin(options: PromptPluginOptions) {
  const paths = [...options.files];
  if (
    !paths.length ||
    new Set(paths).size !== paths.length ||
    paths.some(
      (path) =>
        !/^\.agents\/(?:(?:prompts(?:\/[\w.-]+)?|mcp|glossary)\.md|[\w.-]+\.json)$/.test(path),
    )
  )
    throw new TypeError("List distinct prompt, glossary or MCP files under .agents.");
  let root: string, base: string;
  const inputs = new Set<string>();
  function protect(req: IncomingMessage, res: ServerResponse, next: () => void) {
    const rawPath = (req.url ?? "").split("?")[0];
    const local = rawPath.startsWith(base) ? "/" + rawPath.slice(base.length) : rawPath;
    let path: string;
    try {
      path = decodeURIComponent(local).replaceAll("\\", "/");
    } catch {
      res.statusCode = 400;
      res.end();
      return;
    }
    const file = path.startsWith("/@fs/")
      ? /^[a-z]:\//i.test(path.slice(5))
        ? path.slice(5)
        : path.slice(4)
      : posix.join(root, path);
    if (!inputs.has(posix.normalize(file))) return next();
    res.statusCode = 404;
    res.end();
  }
  return {
    name: "words-with-agents:prompts",
    enforce: "pre" as const,
    perEnvironmentWatchChangeDuringDev: true,
    configResolved(config: { root: string; base: string }) {
      root = config.root.replaceAll("\\", "/");
      base = config.base;
      inputs.clear();
      for (const path of paths) inputs.add(posix.join(root, path));
    },
    configureServer(server: { middlewares: { use(handler: typeof protect): unknown } }) {
      server.middlewares.use(protect);
    },
    watchChange(this: WatchContext, file: string) {
      const { environment } = this;
      if (environment.config.consumer === "server" && inputs.has(file.replaceAll("\\", "/")))
        environment.moduleGraph?.onFileChange(moduleId);
    },
    resolveId(id: string) {
      if (id === specifier) return moduleId;
    },
    async load(this: LoadContext, id: string) {
      if (this.environment.config.consumer !== "server") {
        if (id === moduleId || inputs.has(id.split("?")[0].replaceAll("\\", "/")))
          throw new Error("Agent prompts require a server environment.");
        return;
      }
      if (id !== moduleId) return;
      const directory = await realpath(root);
      const files: Source[] = [];
      for (const path of paths) {
        const file = join(directory, path);
        this.addWatchFile(file);
        try {
          if ((await realpath(file)) !== file || !(await stat(file)).isFile())
            throw new TypeError();
          files.push({ path, text: await readFile(file, "utf8") });
        } catch {
          throw new Error("Use regular prompt files inside the project, without symbolic links.");
        }
      }
      const report = doctor(files, options.doctor);
      const error = report.diagnostics.find((d) => d.severity === "error");
      if (error)
        throw new Error(
          `Prompt check failed (${error.code}) at input ${error.source.file}, line ${error.source.line}.`,
        );
      const { prompts } = compilePrompts(files);
      // Parse JSON as data so a tool named __proto__ stays an own property.
      const data = JSON.stringify({ prompts, mcp: toolCopy(files), report });
      return `export const {prompts,mcp,report} = JSON.parse(${JSON.stringify(data)});`;
    },
  };
}
