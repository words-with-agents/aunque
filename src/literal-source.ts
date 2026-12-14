import type { Entry, Source } from "./catalog.ts";
import { hasTrackedLiteralSource, trackSource } from "./source-mapping.ts";

export function rememberLiteralSource(entry: Entry, file: Source, offset: number) {
  trackSource(entry, file.text.startsWith(entry.text, offset));
  return entry;
}

export function hasLiteralSource(entry: Entry, file?: Source) {
  if (!file) return hasTrackedLiteralSource(entry);
  const { path, line, column } = entry.source;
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
