import type { Entry, Location } from "./catalog.ts";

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
