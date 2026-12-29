import { sourcePath } from "./source-path.ts";
import { posix } from "node:path";
import { sourceLines } from "./source-mapping.ts";
import { scan } from "./scan.ts";
import type { Source, Diagnostic, Location, Entry } from "./catalog.ts";
import type { ConflictDiagnostic } from "./conflicts.ts";
import { rememberLiteralSource } from "./literal-source.ts";

export function prompt(file: Source): Entry {
  return rememberLiteralSource(
    {
      text: file.text,
      id: file.path,
      kind: "prompt",
      holes: 0,
      source: { path: file.path, line: 1, column: 1 },
    },
    file,
    0,
  );
}

type Finding = Diagnostic & Pick<ConflictDiagnostic, "related" | "witness"> & { first?: Location };

export function anonymous(files: readonly Source[]) {
  const numbers = new Map(files.map((file, i) => [file.path, i + 1]));
  const position = ({ path, line, column }: Location) => ({
    file: numbers.get(path)!,
    line,
    column,
  });
  function diagnostic({ code, severity, message, source, related, first, witness }: Finding) {
    return {
      code,
      severity,
      message,
      source: position(source),
      ...(first && { first: position(first) }),
      related: related && position(related),
      witness,
    };
  }
  return { numbers, diagnostic, position };
}

export function prepare(sources: readonly Source[]) {
  const files = sources.map(({ path, text }) => ({
    path: sourcePath(path),
    text,
  }));
  const { numbers, diagnostic, position } = anonymous(files);
  const { entries, diagnostics } = scan(files);
  for (const file of files)
    if (file.path.endsWith(".txt") || !posix.extname(file.path)) entries.push(prompt(file));
  const lineStarts = files.map((file) => sourceLines(file).lineStarts);
  function literal(entry: Entry) {
    const { path, line, column } = entry.source;
    const index = numbers.get(path)! - 1;
    const offset = lineStarts[index][line - 1] + column - 1;
    return files[index].text.startsWith(entry.text, offset);
  }
  return { files, entries, diagnostics, numbers, diagnostic, position, literal };
}
