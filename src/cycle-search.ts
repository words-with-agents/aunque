// Depth-first search for a cycle among steps. lean/Theorems.lean proves that it finishes,
// returns undefined exactly when no action follows itself, and models it as `findCycle`.
export function findCycle<S extends { from: number; to: number }>(active: S[]): S[] | undefined {
  const next = Map.groupBy(active, (edge) => edge.from);
  const stack: S[] = [];
  const depth = new Map<number, number>();
  function visit(from: number): S[] | undefined {
    const start = depth.get(from);
    if (start !== undefined) return stack.slice(start);
    const edges = next.get(from);
    if (!edges) return;
    depth.set(from, stack.length);
    for (const edge of edges) {
      stack.push(edge);
      const cycle = visit(edge.to);
      if (cycle) return cycle;
      stack.pop();
    }
    depth.delete(from);
    next.delete(from);
  }
  for (const from of next.keys()) {
    const cycle = visit(from);
    if (cycle) return cycle;
  }
}
