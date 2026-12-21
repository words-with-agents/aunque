import type { Entry, Location, Source } from "./catalog.ts";

export interface LineIndex {
  lineStarts: number[];
  linePos(offset: number): { line: number; col: number };
}

function createLineIndex(text: string): LineIndex {
  const lineStarts = [0];
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1))
    lineStarts.push(i + 1);
  return {
    lineStarts,
    linePos(offset: number) {
      let low = 0;
      let high = lineStarts.length;
      while (low < high) {
        const mid = (low + high) >> 1;
        if (lineStarts[mid] < offset) low = mid + 1;
        else high = mid;
      }
      if (lineStarts[low] === offset) return { line: low + 1, col: 1 };
      if (low === 0) return { line: 0, col: offset };
      return { line: low, col: offset - lineStarts[low - 1] + 1 };
    },
  };
}

const lines = new WeakMap<Source, { text: string; counter: LineIndex }>();

export function sourceLines(file: Source): LineIndex {
  const cached = lines.get(file);
  if (cached?.text === file.text) return cached.counter;
  const counter = createLineIndex(file.text);
  lines.set(file, { text: file.text, counter });
  return counter;
}

const sourceMappings = new WeakMap<Entry, false | { text: string; source: Location }>();

export function trackSource(entry: Entry, literal: boolean) {
  sourceMappings.set(entry, literal && { text: entry.text, source: { ...entry.source } });
}

export function hasLiteralSource(entry: Entry) {
  const mapping = sourceMappings.get(entry);
  if (mapping === undefined) return !("origins" in entry);
  return matchesMapping(entry, mapping);
}

export function hasTrackedLiteralSource(entry: Entry) {
  return matchesMapping(entry, sourceMappings.get(entry));
}

function matchesMapping(entry: Entry, mapping: false | { text: string; source: Location } | undefined) {
  return (
    !!mapping &&
    mapping.text === entry.text &&
    mapping.source.path === entry.source.path &&
    mapping.source.line === entry.source.line &&
    mapping.source.column === entry.source.column
  );
}
