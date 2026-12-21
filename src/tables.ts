import type { Entry, Location } from "./catalog.ts";
import { isExample } from "./clauses.ts";
import { citedPassages } from "./context.ts";
import type { CompileOptions } from "./compiler.ts";

export interface TableCell {
  source: Location;
  start: number;
  end: number;
  text: string;
}

export interface InstructionRow {
  source: Location;
  start: number;
  end: number;
  scope: string;
  rank: number;
  kind: "order" | "action";
  modality: "usual" | "required";
  condition: string;
  startsAt?: number;
  steps: TableCell[];
  headers: TableCell[];
  cells: TableCell[];
}

// Escaped separators stay in the literal UTF-16 span, including the backslash.
function split(cell: TableCell, separator: RegExp) {
  const parts: TableCell[] = [];
  let from = 0;
  function take(to: number) {
    const raw = cell.text.slice(from, to);
    const text = raw.trim();
    const offset = from + raw.length - raw.trimStart().length;
    const start = cell.start + offset;
    const source = { ...cell.source, column: cell.source.column + offset };
    parts.push({ text, start, end: start + text.length, source });
  }
  for (const match of cell.text.matchAll(separator)) {
    if (match[0].startsWith("\\")) continue;
    take(match.index);
    from = match.index + match[0].length;
  }
  take(cell.text.length);
  return parts;
}

function columns(row: TableCell) {
  const cells = split(row, /\\.|\|/g);
  if (!cells[0].text) cells.shift();
  if (!cells.at(-1)?.text) cells.pop();
  return cells;
}

export function readInstructionTables(
  entry: Entry,
  { scope = entry.id, rank = 0 }: CompileOptions = {},
): InstructionRow[] {
  if (!Number.isSafeInteger(rank) || rank < 0) throw new RangeError("Expected a nonnegative rank.");
  if (!entry.text.includes("|") || !/\b(?:request|condition)\b/i.test(entry.text)) return [];
  const rows: InstructionRow[] = [];
  let headers: TableCell[] | undefined;
  let previous = 0;
  let separated = false;
  for (const row of citedPassages(entry, true)) {
    const { source, line: text, index: start } = row;
    if (source.line !== previous + 1) headers = undefined;
    previous = source.line;
    if (!text.includes("|") || row.header || row.listItems.length || row.guards.length) {
      headers = undefined;
      continue;
    }
    const end = start + text.length;
    const cells = columns({ text, start, end, source });
    const label = cells.map((c) => c.text.toLowerCase()).join("|");
    if (
      label === "request|starts at|usual order" ||
      label === "request|starts at|required order" ||
      label === "condition|required action"
    ) {
      headers = cells;
      separated = false;
      continue;
    }
    if (!headers) continue;
    if (!separated) {
      separated = cells.length === headers.length && cells.every((c) => /^:?-+:?$/.test(c.text));
      if (!separated) headers = undefined;
      continue;
    }
    if (
      cells.length !== headers.length ||
      cells.some((c) => !c.text || isExample(c.text)) ||
      /\uFFFC|\{\{|\$\{/.test(text)
    )
      continue;
    const condition = cells[0].text;
    const common = { source, start, end, headers, cells, scope, rank, condition };
    if (cells.length === 2) {
      rows.push({ ...common, kind: "action", modality: "required", steps: [cells[1]] });
      continue;
    }
    const startsAt = Number(cells[1].text);
    if (!/^[1-9]\d*$/.test(cells[1].text) || !Number.isSafeInteger(startsAt)) continue;
    const steps = split(cells[2], /\\.|[,;]\s*(?:then\s+)?|\s+then\s+/gi).flatMap((step) =>
      /^\d+\s+and\s+\d+$/i.test(step.text) ? split(step, /\s+and\s+/gi) : [step],
    );
    if (steps.some((step) => !step.text)) continue;
    const modality = /^usual /i.test(headers[2].text) ? "usual" : "required";
    rows.push({ ...common, kind: "order", modality, startsAt, steps });
  }
  return rows;
}
