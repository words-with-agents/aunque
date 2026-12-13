import { isDeepStrictEqual } from "node:util";
import type { Entry } from "./catalog.ts";
import type { CompileOptions, DirectiveNode } from "./compiler.ts";

export function approvals<T extends object>() {
  const pending = new WeakMap<
    T,
    {
      entry: Entry;
      options: CompileOptions;
      rule: DirectiveNode;
    }
  >();

  function approve(
    proposal: T,
    entry: Entry,
    decision: { approved: true },
    options: CompileOptions = {},
  ): DirectiveNode {
    const state = pending.get(proposal);
    if (
      decision?.approved !== true ||
      !state ||
      !isDeepStrictEqual(state.entry, structuredClone(entry)) ||
      !isDeepStrictEqual(state.options, structuredClone(options))
    )
      throw new TypeError("Approval requires the original proposal and unchanged input.");
    pending.delete(proposal);
    return structuredClone(state.rule);
  }
  return { pending, approve };
}
