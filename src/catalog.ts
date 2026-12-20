import { sourceLines, trackSource } from "./source-mapping.ts";

export interface Source {
  path: string;
  text: string;
}

export interface Location {
  path: string;
  line: number;
  column: number;
}

export interface Branch {
  source: Location;
  when: boolean;
}

export interface Entry {
  id: string;
  kind: string;
  text: string;
  source: Location;
  holes: number;
  branches?: Branch[];
  htmlBeforeStart?: true;
  enclosingProhibition?: { depth: number; source: Location };
}

export interface Diagnostic {
  code: string;
  severity: "error" | "warning";
  message: string;
  source: Location;
  related?: Location;
}

export interface Catalog {
  entries: Entry[];
  diagnostics: Diagnostic[];
}

export interface Plugin {
  extract?(file: Source, catalog: Catalog): void;
  analyze?(catalog: Catalog): void;
}

export function locate(file: Source, offset: number): Location {
  if (offset === 0) return { path: file.path, line: 1, column: 1 };
  const { line, col } = sourceLines(file).linePos(offset);
  return { path: file.path, line, column: col };
}

export function add(
  catalog: Catalog,
  file: Source,
  kind: string,
  key: string,
  text: string,
  offset: number,
  holes = 0,
  branches: Branch[] = [],
) {
  const entry: Entry = {
    id: file.path + "#" + key,
    kind,
    text,
    source: locate(file, offset),
    holes,
    ...(branches.length ? { branches } : {}),
  };
  trackSource(entry, file.text.startsWith(text, offset));
  catalog.entries.push(entry);
  return entry;
}

export function report(
  catalog: Catalog,
  source: Location,
  code: string,
  message: string,
  severity: Diagnostic["severity"] = "error",
) {
  catalog.diagnostics.push({ code, source, message, severity });
}
