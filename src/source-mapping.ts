import { LineCounter } from "yaml";
import type { Entry, Location, Source } from "./catalog.ts";

const lines = new WeakMap<Source, { text: string; counter: LineCounter }>();

export function sourceLines(file: Source) {
  const cached = lines.get(file);
  if (cached?.text === file.text) return cached.counter;
  const { text } = file;
  const counter = new LineCounter();
  counter.addNewLine(0);
  for (let i = text.indexOf("\n"); i !== -1; i = text.indexOf("\n", i + 1))
    counter.addNewLine(i + 1);
  lines.set(file, { text, counter });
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
