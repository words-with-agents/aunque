import { posix } from "node:path";
import { locate, type Source, type Diagnostic } from "./catalog.ts";
import { inlineCommentFilter, projectGuide } from "./markdown.ts";

const script =
  /^(?:(?:pnpm|yarn|npx) (?:exec )?)?(?:tsx|node|bun|python3?) ((?:[\w.-]+\/)*[\w.-]+\.(?:[cm]?[jt]sx?|py))(?:\s+#.*)?$/;

function* commands(file: Source) {
  const comments = inlineCommentFilter();
  const directory = posix.dirname(file.path);
  let cwd: string | undefined = directory;
  let fence = "",
    shell = false;
  for (const { 0: raw, index } of file.text.matchAll(/^[^\n]*/gm)) {
    const line = fence ? raw : comments.filter(raw);
    if (line === undefined) continue;
    const marker = /^\s*(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) {
        fence = marker[1];
        shell = /^(?:sh|bash|shell|zsh)$/.test(marker[2].trim());
      } else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = "";
      cwd = directory;
      continue;
    }
    if (!fence) cwd = directory;
    if (fence && !shell) continue;
    if (!fence && /\b(?:not|never|avoid|instead of|don't|don’t)\b/i.test(line)) continue;
    const spans = fence ? [line.trim()] : Array.from(line.matchAll(/`([^`]+)`/g), (m) => m[1]);
    let offset = 0;
    for (const command of spans) {
      const start = line.indexOf(command, offset);
      offset = start + command.length;
      if (/^cd(?:\s|$)/.test(command)) {
        const cd = /^cd ([\w.-]+(?:\/[\w.-]+)*\/?)$/.exec(command);
        cwd = cd && cwd ? posix.join(cwd, cd[1]) : undefined;
      }
      const match = script.exec(command);
      if (!cwd || !match) continue;
      const path = posix.join(cwd, match[1]);
      const relative = posix.isAbsolute(path) ? posix.relative(directory, path) : path;
      if (relative === ".." || relative.startsWith("../")) continue;
      yield { path, offset: index + start + command.indexOf(match[1]) };
    }
  }
}

export function checkScripts(files: readonly Source[], paths: readonly string[]) {
  const inventory = new Set([
    ...files.map((f) => f.path),
    ...paths.map((p) => posix.normalize(p.replaceAll("\\", "/"))),
  ]);
  const diagnostics: Diagnostic[] = [];
  for (const file of files) {
    if (!projectGuide.test(posix.basename(file.path))) continue;
    for (const { path, offset } of commands(file)) {
      if (inventory.has(path)) continue;
      diagnostics.push({
        code: "guide.missingScript",
        severity: "warning",
        source: locate(file, offset),
        message:
          "This script is absent from the complete inventory. Check the example and working directory.",
      });
    }
  }
  return diagnostics;
}
