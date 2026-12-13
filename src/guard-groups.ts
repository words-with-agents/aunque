export type Guard = [atom: number, positive: boolean, anyOf?: number][];

export function guardGroups(guard: Guard) {
  // A string key keeps each ungrouped condition separate from numeric group IDs.
  return Array.from(Map.groupBy(guard, ([, , group], i) => group ?? String(i)).values());
}

export function guardHolds(groups: Guard[], scenario: number) {
  return groups.every((group) =>
    group.some(([i, positive]) => Boolean(scenario & (1 << i)) === positive),
  );
}
