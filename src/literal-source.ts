import type { Entry, Location, Source } from "./catalog.ts";

const literals = new WeakMap<Entry, { text: string; source: Location }>();

export function rememberLiteralSource(entry: Entry, file: Source, offset: number) {
  if (file.text.startsWith(entry.text, offset)) {
    literals.set(entry, { text: entry.text, source: { ...entry.source } });
  }
  return entry;
}

export function hasLiteralSource(entry: Entry, file?: Source) {
  const { path, line, column } = entry.source;
  if (!file) {
    const literal = literals.get(entry);
    if (!literal) return false;
    return (
      literal.text === entry.text &&
      literal.source.path === path &&
      literal.source.line === line &&
      literal.source.column === column
    );
  }
  if (
    file.path !== path || !Number.isInteger(line) || line < 1 ||
    !Number.isInteger(column) || column < 1
  ) return false;
  let start = 0;
  for (let row = 1; row < line; row++) {
    const newline = file.text.indexOf("\n", start);
    if (newline < 0) return false;
    start = newline + 1;
  }
  const end = file.text.indexOf("\n", start);
  const offset = start + column - 1;
  return offset <= (end < 0 ? file.text.length : end) && file.text.startsWith(entry.text, offset);
}
