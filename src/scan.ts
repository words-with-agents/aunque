import { createRequire } from "node:module";
import { posix } from "node:path";
import type * as glosslintTypes from "glosslint";
import { checkPackageManagers } from "./package-manager.ts";
import { code, workflow } from "./code.ts";
import { type Source, type Plugin, type Catalog, locate, report } from "./catalog.ts";
import { markdown } from "./markdown.ts";
import { capture, document, compare } from "./mcp.ts";

const require = createRequire(import.meta.url);
let glosslintMod: typeof glosslintTypes | undefined;
function loadGlosslint(): typeof glosslintTypes {
  return (glosslintMod ??= require("glosslint"));
}

export function scan(files: readonly Source[], plugins: readonly Plugin[] = []): Catalog {
  const catalog: Catalog = { entries: [], diagnostics: [] };
  const manifests = new Map<string, Source>();
  const servers = [];
  const docs = [];
  const glossaries = [];
  for (const file of files) {
    if (/\.[cm]?[jt]sx?$/.test(file.path)) code(file, catalog);
    if (/\.ya?ml$/.test(file.path)) workflow(file, catalog);
    if (file.path.endsWith(".json")) {
      const path = posix.normalize(file.path.replaceAll("\\", "/"));
      const dir = posix.dirname(path);
      if (posix.basename(path) === "package.json" && !dir.split("/").includes(".agents"))
        manifests.set(dir, file);
      else {
        const server = capture(file, catalog);
        if (server) servers.push(server);
      }
    } else if (file.path.endsWith(".agents/glossary.md")) glossaries.push(file);
    else if (file.path.endsWith(".md")) {
      if (file.path.endsWith(".agents/mcp.md")) docs.push(document(file, catalog));
      else markdown(file, catalog);
    }
    for (const plugin of plugins) plugin.extract?.(file, catalog);
  }
  if (manifests.size) checkPackageManagers(files, manifests, catalog);
  for (const doc of docs) compare(catalog, doc, servers);
  if (glossaries.length) {
    const { createMatcher, readGlossary, check } = loadGlosslint();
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
  }
  for (const plugin of plugins) plugin.analyze?.(catalog);
  return catalog;
}
