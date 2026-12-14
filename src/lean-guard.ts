import type { Guard } from "./guard-groups.ts";

export function nat(n: number) {
  if (!Number.isSafeInteger(n) || n < 0) throw new RangeError("Expected a natural number.");
  return String(n);
}

export function bool(value: boolean) {
  if (typeof value !== "boolean") throw new TypeError("Expected a truth value.");
  return String(value);
}

export function encodeGuard(groups: Guard[]) {
  const alternatives = (g: Guard) =>
    "[" + g.map(([i, b]) => "(" + nat(i) + "," + bool(b) + ")").join(",") + "]";
  return "[" + groups.map(alternatives).join(",") + "]";
}
