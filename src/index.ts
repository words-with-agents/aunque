import { code, workflow } from "./code.ts";
export { prompt } from "./code.ts";
import { type Source, type Plugin, type Catalog, locate, report } from "./catalog.ts";
import { markdown } from "./markdown.ts";
import { capture, document, compare } from "./mcp.ts";
import { createMatcher, readGlossary, check } from "glosslint";
export * from "./catalog.ts";

export function scan(files: readonly Source[], plugins: readonly Plugin[] = []): Catalog {
  const catalog: Catalog = { entries: [], diagnostics: [] };
  const servers = [];
  const docs = [];
  const glossaries = [];
  for (const file of files) {
    if (/\.[cm]?[jt]sx?$/.test(file.path)) code(file, catalog);
    if (/\.ya?ml$/.test(file.path)) workflow(file, catalog);
    if (file.path.endsWith(".json")) {
      const server = capture(file, catalog);
      if (server) servers.push(server);
    } else if (file.path.endsWith(".agents/glossary.md")) glossaries.push(file);
    else if (file.path.endsWith(".md")) {
      if (file.path.endsWith(".agents/mcp.md")) docs.push(document(file, catalog));
      else markdown(file, catalog);
    }
    for (const plugin of plugins) plugin.extract?.(file, catalog);
  }
  for (const doc of docs) compare(catalog, doc, servers);
  for (const file of glossaries) {
    const { corpus, problems } = readGlossary(file.text);
    if (!corpus || problems.length) {
      report(catalog, locate(file, 0), "glossary.invalid", "Check the project glossary.");
      continue;
    }
    const matcher = createMatcher(corpus);
    for (const entry of catalog.entries) {
      for (const hit of check(matcher, entry.text)) {
        const source = { ...entry.source };
        if (
          (entry.source.path.endsWith(".md") && entry.kind !== "skill") ||
          entry.id.endsWith("#body")
        ) {
          const prefix = entry.text.slice(0, hit.start);
          source.line += prefix.split("\n").length - 1;
          source.column = prefix.includes("\n")
            ? hit.start - prefix.lastIndexOf("\n")
            : source.column + hit.start;
        }
        report(
          catalog,
          source,
          "glossary." + hit.code,
          "Review this wording against the glossary.",
          "warning",
        );
      }
    }
  }
  for (const plugin of plugins) plugin.analyze?.(catalog);
  return catalog;
}

export * from "./logic.ts";
export * from "./lean.ts";
export * from "./score.ts";

export * from "./skills.ts";

export * from "./clauses.ts";

export * from "./turns.ts";

export * from "./conflicts.ts";

export * from "./revision.ts";
