import { createRequire } from "node:module";
import type * as jsoncTypes from "jsonc-parser";
import { norms } from "./logic.ts";

const require = createRequire(import.meta.url);
let jsoncMod: typeof jsoncTypes | undefined;
function loadJsonc(): typeof jsoncTypes {
  return (jsoncMod ??= require("jsonc-parser"));
}

export const readingReplyLimit = 4096;

export function parseReading(raw: string, limit = readingReplyLimit): unknown {
  if (typeof raw !== "string" || raw.length > limit) invalid();
  try {
    const data: unknown = JSON.parse(raw);
    // JSON.parse silently keeps the last value for duplicate keys.
    const objects: Set<string>[] = [];
    const { visit } = loadJsonc();
    visit(raw, {
      onObjectBegin() {
        objects.push(new Set());
      },
      onObjectProperty(key) {
        const keys = objects[objects.length - 1];
        if (keys.has(key)) invalid();
        keys.add(key);
      },
      onObjectEnd() {
        objects.pop();
      },
    });
    return data;
  } catch {
    // Syntax errors can include the private response.
    invalid();
  }
}

export function invalid(): never {
  throw new TypeError("Invalid directive proposal.");
}

export function fields(value: unknown, keys: string[]): asserts value is Record<string, unknown> {
  if (
    !value ||
    typeof value !== "object" ||
    Object.keys(value).length !== keys.length ||
    !keys.every((key) => Object.hasOwn(value, key))
  )
    invalid();
}

/** Locate a quote that occurs exactly once. A missing quote gets a negative start. */
export function findQuote(text: string, words: string): [number, number] {
  const start = text.indexOf(words);
  if (start !== text.lastIndexOf(words)) invalid();
  return [start, start + words.length];
}

export function quoteReader(text: string) {
  const spans: [number, number][] = [];
  function quote(span: unknown) {
    if (!Array.isArray(span) || span.length !== 2 || !span.every(Number.isSafeInteger)) invalid();
    const [a, b] = span;
    if (a < 0 || a >= b || b > text.length || spans.some(([l, r]) => l < b && a < r)) invalid();
    const words = text.slice(a, b);
    if (
      !words.isWellFormed() ||
      words.trim() !== words ||
      words.endsWith(".") ||
      !/\p{L}/u.test(words) ||
      /[\p{L}\p{M}\p{N}_]$/u.test(text.slice(0, a)) ||
      /^[\p{L}\p{M}\p{N}_]/u.test(text.slice(b))
    )
      invalid();
    spans.push([a, b]);
    return { start: a, end: b, words: words.normalize().replace(/\s+/g, " ") };
  }
  return quote;
}

export function directive<T>(data: unknown, quote: (span: unknown) => T) {
  fields(data, ["norm", "action", "conditions"]);
  const norm = norms.find((n) => n === data.norm);
  if (!norm || !Array.isArray(data.conditions) || data.conditions.length > 8) invalid();
  const action = quote(data.action);
  const conditions = data.conditions.map((condition: unknown) => {
    fields(condition, ["atom", "positive", "exception"]);
    const { atom, positive, exception } = condition;
    if (typeof positive !== "boolean" || typeof exception !== "boolean") invalid();
    return { atom: quote(atom), positive, exception };
  });
  return { action, norm, conditions };
}
