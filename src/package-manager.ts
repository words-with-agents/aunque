import { createRequire } from "node:module";
import { posix } from "node:path";
import type * as jsoncTypes from "jsonc-parser";
import type { ParseError } from "jsonc-parser";
import { locate, type Source, type Catalog } from "./catalog.ts";
import { promptContext } from "./context.ts";
import { projectGuide } from "./markdown.ts";

const require = createRequire(import.meta.url);
let jsoncMod: typeof jsoncTypes | undefined;
function loadJsonc(): typeof jsoncTypes {
  return (jsoncMod ??= require("jsonc-parser"));
}

const scopedHeading =
  /\b(?:for|workspace|subpackage|examples?|legacy|migration|deprecated|historical|windows|macos|linux|unix|wsl|freebsd)\b|[\\/]/i;

function pin(file: Source) {
  const { parseTree } = loadJsonc();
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
    if (!projectGuide.test(posix.basename(path))) continue;
    const manifest = manifests.get(posix.dirname(path));
    const expected = manifest && pin(manifest);
    if (!expected) continue;
    const { passages } = promptContext(
      { id: file.path, kind: "instructions", source: locate(file, 0), text: file.text, holes: 0 },
      { setextHeadings: true },
    );
    const lines = file.text.split("\n");
    let scoped: number | undefined;
    for (const row of passages.values()) {
      if (row.heading && !row.listItems.length && (!scoped || row.heading.length <= scoped))
        scoped = scopedHeading.test(row.line) ? row.heading.length : undefined;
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
      const suffix = /\s+\(package manager\)\.?$/i.exec(text);
      const requirement =
        /^(?:[\w.-]+ )*development requires (pnpm|npm|yarn) v(\d+)(?: and Node(?:\.js)? v[\d.]+(?:(?:,|,? or) v[\d.]+)*)?\.?$/i.exec(text);
      if (!label && !suffix && !requirement) continue;
      const claim = suffix
        ? text.slice(label.length, suffix.index)
        : text.slice(label.length).replace(/\.$/, "");
      const match = requirement ?? /^(pnpm|npm|yarn|bun)(?:@|\s+v?)(\d+\.\d+\.\d+)$/i.exec(claim);
      if (!match) continue;
      const manager = match[1].toLowerCase();
      // Bun also names a runtime. Only a package manager label resolves that ambiguity.
      if (manager === "bun" && expected.manager !== manager && !suffix && /^use/i.test(label))
        continue;
      const version = requirement ? expected.version.split(".")[0] : expected.version;
      if (expected.manager === manager && version === match[2]) continue;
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
