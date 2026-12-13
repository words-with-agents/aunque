import { posix } from "node:path";
import { parseTree, type ParseError } from "jsonc-parser";
import { locate, type Source, type Catalog } from "./catalog.ts";
import { promptContext } from "./context.ts";

function pin(file: Source) {
  const errors: ParseError[] = [];
  const root = parseTree(file.text, errors, { disallowComments: true });
  if (errors.length || root?.type !== "object") return;
  const fields = root.children?.filter((p) => p.children?.[0].value === "packageManager");
  if (fields?.length !== 1) return;
  const value = fields[0].children?.[1];
  if (value?.type !== "string") return;
  const match = /^(pnpm|npm|yarn|bun)@(\d+\.\d+\.\d+)(?:\+sha\d+\.[\da-f]+)?$/i.exec(value.value);
  if (match)
    return {
      manager: match[1].toLowerCase(),
      version: match[2],
      source: locate(file, value.offset + 1),
    };
}

export function checkPackageManagers(
  files: readonly Source[],
  manifests: Map<string, Source>,
  catalog: Catalog,
) {
  for (const file of files) {
    const path = posix.normalize(file.path.replaceAll("\\", "/"));
    if (!/^(?:AGENTS|CLAUDE)\.md$/.test(posix.basename(path))) continue;
    const manifest = manifests.get(posix.dirname(path));
    const expected = manifest && pin(manifest);
    if (!expected) continue;
    const { passages } = promptContext({
      id: file.path,
      kind: "instructions",
      source: locate(file, 0),
      text: file.text,
      holes: 0,
    });
    const lines = file.text.split("\n");
    let scoped: number | undefined;
    for (const row of passages.values()) {
      if (row.heading && (!scoped || row.heading.length <= scoped)) {
        scoped =
          /\b(?:for|workspace|subpackage|example|legacy|migration|deprecated|historical)\b|[\\/]/i.test(
            row.line,
          )
            ? row.heading.length
            : undefined;
      }
      if (scoped) continue;
      if (
        row.header ||
        row.guards.length ||
        row.listItems.length > 1 ||
        row.item?.dependent ||
        row.continues ||
        row.wraps
      )
        continue;
      const previous = lines[row.source.line - 2];
      if (previous?.trimEnd().endsWith(":")) continue;
      const raw = file.text.slice(row.index, row.index + row.line.length);
      const text = raw.replaceAll("**", "").replace(/`([^`]+)`/g, "$1");
      const label = /^(?:package manager:\s*|use\s+)/i.exec(text)?.[0] ?? "";
      if (!label && !/\(package manager\)\.?$/i.test(text)) continue;
      const claim = text.slice(label.length).replace(/(?:\s+\(package manager\))?\.?$/i, "");
      const match = /^(pnpm|npm|yarn|bun)(?:@|\s+v?)(\d+\.\d+\.\d+)$/i.exec(claim);
      if (!match) continue;
      const manager = match[1].toLowerCase();
      // Bun also names a runtime. Only a package manager label resolves that ambiguity.
      if (manager === "bun" && expected.manager !== manager && /^use/i.test(label)) continue;
      if (expected.manager === manager && expected.version === match[2]) continue;
      const offset = raw.indexOf(match[1]);
      if (offset < 0) continue;
      catalog.diagnostics.push({
        code: "guide.packageManager",
        severity: "warning",
        message: "Check the package manager and version against the adjacent package.json.",
        source: locate(file, row.index + offset),
        related: expected.source,
      });
    }
  }
}
