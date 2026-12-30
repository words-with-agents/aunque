import { isDeepStrictEqual } from "node:util";
import type { Entry, Location } from "./catalog.ts";
import { hasLiteralSource } from "./source-mapping.ts";
import {
  headerCondition,
  proseGuard,
  proseRows,
  proseSentences,
  type ClauseCondition,
  type ProseRow,
} from "./clauses.ts";
import type { CompiledPrompt, DirectiveNode, PromptNode } from "./compiler.ts";

export interface PromptScope {
  id: string;
  parent?: string;
  kind: "heading" | "list" | "paragraph";
  source: Location;
  start: number;
  end: number;
  text: string;
  guarded: boolean;
  condition?: ClauseCondition;
}

export interface PromptRelation {
  kind: "inherits" | "continues" | "candidate" | "refers" | "follows";
  from: string;
  to: string;
}

function columns(prefix: string) {
  let width = 0;
  for (const char of prefix) width += char === "\t" ? 4 - (width % 4) : 1;
  return width;
}

interface ListItem {
  start: number;
  indent: number;
  dependent: boolean;
  continuationRows: number;
  last?: Passage;
}

export interface Passage extends ProseRow {
  indent: number;
  item?: ListItem;
  offset: number;
  continues: boolean;
  wraps?: boolean;
  scope: PromptScope;
  guards: PromptScope[];
  header: boolean;
  guardedIntro?: number;
  enclosing?: Passage;
}

let activePassages: { entry: Entry; rows?: Passage[] } | undefined;

export function withCitedPassages<T>(entry: Entry, run: () => T): T {
  const previous = activePassages;
  activePassages = { entry };
  try {
    return run();
  } finally {
    activePassages = previous;
  }
}

export function citedPassages(entry: Entry, includeTables = false): Iterable<Passage> {
  // A decoded YAML scalar does not preserve offsets in the original document.
  if (
    entry.holes ||
    entry.branches?.length ||
    (entry.kind === "skill" && entry.id.endsWith("#description"))
  )
    return [];
  if (!includeTables && activePassages?.entry === entry) {
    return (activePassages.rows ??= Array.from(
      promptContext(entry, {
        inlineComments: true,
        setextHeadings: true,
        excludeExampleBlocks: true,
        includeTables: false,
      }).passages.values(),
    ));
  }
  return promptContext(entry, {
    inlineComments: !includeTables,
    setextHeadings: true,
    excludeExampleBlocks: true,
    includeTables,
  }).passages.values();
}

export function promptContext(entry: Entry, options: Parameters<typeof proseRows>[2] = {}) {
  const scopes: PromptScope[] = [];
  const passages = new Map<number, Passage>();
  const stack: {
    scope: PromptScope;
    row: Passage;
    depth: number;
    lead: boolean;
    owner?: number;
    ownsItem: boolean;
  }[] = [];
  let previous: Passage | undefined;
  let holes = 0;
  const rows = proseRows(entry, true, options);
  let next: ProseRow | undefined = rows.next().value;
  const items: ListItem[] = [];
  let number = entry.source.line;
  for (const raw of entry.text.split("\n")) {
    const row = next?.source.line === number++ ? next : undefined;
    if (row) next = rows.next().value;
    if (!raw.trim()) continue;
    const indent = /^[ \t]*/.exec(raw)![0];
    const width = columns(indent);
    if (!row) {
      const owner = items.findLast((item) => width >= item.indent);
      if (owner) {
        owner.dependent = true;
        owner.continuationRows++;
      }
      continue;
    }
    const { heading, list, index, line, source, rowIndex } = row;
    const lead = row.introducesList;
    const { intro, title, unsupported, ambiguous, guarded, owners: listItems } = proseGuard(row);
    const header = !!heading || guarded;
    const owner = listItems.at(-1);
    while (items.length && !listItems.includes(items.at(-1)!.start)) items.pop();
    let item = items.at(-1);
    if (item) {
      item.dependent = true;
      item.continuationRows++;
    }
    const adjacent = item?.last ?? (
      previous?.listItems.at(-1) === owner && source.line === (previous?.source.line ?? -2) + 1
        ? previous
        : undefined
    );
    // At each indentation a standalone guard encloses the bullets at that indent.
    const depth = heading ? heading.length : 7 + width * 2 + Number(!!list);
    const outside = stack.findIndex((frame) => frame.owner !== undefined && !listItems.includes(frame.owner));
    if (outside >= 0) stack.length = outside;
    if (heading) {
      while (stack.length) {
        const frame = stack.at(-1)!;
        if (
          frame.owner !== owner ||
          (frame.ownsItem && frame.scope.kind !== "heading") ||
          frame.depth < depth
        )
          break;
        stack.pop();
      }
    } else if (header || list || (!adjacent && previous?.scope.kind === "list" && !previous.header)) {
      while (stack.length && stack.at(-1)!.depth >= depth) stack.pop();
    }
    const prior = !header && !list && adjacent && !adjacent.header ? adjacent : undefined;
    if (item && prior) {
      const frame = stack.findLastIndex(({ scope }) => scope === prior.scope);
      if (frame >= 0) stack.length = frame + 1;
    }
    const scope: PromptScope = prior?.scope ?? {
      id: entry.id + "#scope@" + index,
      parent: stack.at(-1)?.scope.id,
      kind: heading ? "heading" : list || guarded ? "list" : "paragraph",
      source: guarded && intro ? { ...source, column: source.column + intro.start } : source,
      start: index,
      end: index + line.length,
      text: heading ? (line ? heading + " " + line : heading) : (list ?? "") + line,
      guarded,
      condition:
        guarded && !ambiguous && !unsupported && !referenceCue(title, true)
          ? headerCondition(title)
          : undefined,
    };
    if (prior) {
      scope.text += "\n" + (item ? indent : "") + line;
      scope.end = index + line.length;
    } else scopes.push(scope);
    const guards = stack.map((item) => item.scope).filter((s) => s.guarded);
    const continues = !!prior && !/[.!?;][*_]*$/.test(prior.line);
    if (continues) prior.wraps = true;
    if (list) {
      const prefix = /^[ \t]*(?:[-+*•]|\d+[.)])([ \t]+)/.exec(list)!;
      const width = columns(prefix[0]);
      const markerEnd = columns(prefix[0].slice(0, -prefix[1].length));
      item = {
        start: rowIndex,
        indent: width - markerEnd <= 4 ? width : markerEnd + 1,
        // A modeled lead is already part of the row's inherited conditions.
        dependent: stack.some((s) => s.lead && !s.scope.condition),
        continuationRows: 0,
      };
      items.push(item);
    }
    previous = {
      ...row,
      indent: width,
      listItems,
      item,
      scope,
      guards,
      header: header && !intro,
      guardedIntro: guarded ? intro?.start : undefined,
      offset: scope.text.length - line.length,
      continues,
      enclosing: stack.at(-1)?.row,
    };
    if (item) item.last = previous;
    passages.set(source.line, previous);
    if (header || list || lead)
      stack.push({ scope, row: previous, depth, lead, owner, ownsItem: owner === rowIndex });
    if (!heading) holes += line.match(/\{\{|\$\{/g)?.length ?? 0;
  }
  return { scopes, passages, holes };
}

export function referenceCue(sentence: string, previous: boolean) {
  const text = sentence
    .normalize()
    .replaceAll("**", "")
    .replace(/[.!;]$/, "");
  if (
    /\b(?:it|them|do the same)\b/i.test(text) ||
    (previous && /\b(?:this|that|these|those)$/i.test(text))
  )
    return "pronoun";
}

const singularObjects = new Set(
  "agenda archive brief checklist copy decision document draft file form image invoice library list log message note page plan record report request result status summary template tool".split(" "),
);
const pluralObjects = new Set(
  "archives checklists children copies decisions documents drafts files forms images invoices libraries lists logs messages notes pages plans records reports requests results statuses summaries templates tools".split(" "),
);

export function objectPronoun(noun: string) {
  const word = noun.toLowerCase();
  return singularObjects.has(word) ? "it" : pluralObjects.has(word) ? "them" : undefined;
}

export function directObject(action: string) {
  const match = /^\p{L}+ (the (?:[A-Z]{2,} )?(\p{L}+))$/u.exec(action);
  if (!match) return;
  const [, object, noun] = match;
  const pronoun = objectPronoun(noun);
  if (pronoun) return { object, pronoun };
}

export function paragraphCandidate(
  prior: DirectiveNode,
  scope: PromptScope,
  row: Passage,
  text: string,
  action?: string,
) {
  if (
    scope.kind !== "paragraph" ||
    row.scope.kind !== "paragraph" ||
    scope.parent !== row.scope.parent ||
    prior.start !== scope.start ||
    prior.end !== scope.end ||
    row.offset ||
    row.continues ||
    row.wraps ||
    prior.conditions.length ||
    prior.temporal
  )
    return false;
  const target = directObject(prior.action);
  if (!target) return false;
  return action?.slice(action.indexOf(" ") + 1) === target.pronoun;
}

export function readingContext(compiled: CompiledPrompt) {
  const { nodes, scopes, relations } = compiled;
  const byScope = new Map(scopes.map((s) => [s.id, s]));
  const byNode = new Map(nodes.map((n, id) => [n.id, id]));
  const references = Map.groupBy(
    relations.filter((r) => r.kind === "candidate" || r.kind === "refers" || r.kind === "continues"),
    (r) => r.from,
  );

  function read(node: PromptNode) {
    const scope = node.parent && byScope.get(node.parent);
    if (!scope) return { context: "", independent: false };
    let headings = "";
    for (let id = scope.parent; id;) {
      const parent = byScope.get(id)!;
      headings = parent.text + "\n" + headings;
      id = parent.parent;
    }
    headings = headings.slice(0, 512);
    const candidate = references.get(node.id)?.find((r) => r.kind === "candidate");
    if (candidate) {
      const prior = nodes[byNode.get(candidate.to)!];
      headings += byScope.get(prior.parent!)!.text.slice(0, 512) + "\n\n";
    }
    const limit = 2048 - headings.length;
    const from = Math.max(
      0,
      Math.min((node.passage?.offset ?? 0) - Math.floor(limit / 2), scope.text.length - limit),
    );
    return {
      context: (headings + scope.text.slice(from, from + limit)).trim().toWellFormed(),
      independent: !!node.independent && !!node.passage?.leading,
    };
  }

  return { byScope, byNode, references, read };
}

export interface ScopeCitation {
  kind: "heading" | "lead" | "list";
  source: Location;
  start: number;
  end: number;
  text: string;
  guarded: boolean;
  condition?: ClauseCondition;
}

function indexPassages(entry: Entry) {
  const rows = new Map<number, Passage>();
  const markers = new Map<number, Passage>();
  const introductions = new Map<number, Passage>();
  const listLeads = new Map<number | undefined, Passage>();
  let previous: Passage | undefined;
  for (const row of citedPassages(entry)) {
    rows.set(row.source.line, row);
    if (row.list) markers.set(row.rowIndex, row);
    const owner = row.listItems.at(-1);
    if (row.list && owner === row.rowIndex) {
      const parent = row.listItems.at(-2);
      if (
        previous?.introducesList &&
        previous.listItems.at(-1) === parent &&
        !entry.text.slice(entry.text.indexOf("\n", previous.rowIndex), row.rowIndex).trim()
      )
        listLeads.set(parent, previous);
      const lead = listLeads.get(parent);
      if (lead) introductions.set(owner, lead);
    } else listLeads.delete(owner);
    previous = row;
  }
  return { rows, markers, introductions };
}

/** Index the visible rows once when a report asks for several nodes in the same entry. */
export function scopeReader(entry: Entry, compiled: CompiledPrompt) {
  if (!hasLiteralSource(entry)) return () => undefined;
  const scopes = new Map(compiled.scopes.map((scope) => [scope.id, scope]));
  const inherited = Map.groupBy(
    compiled.relations.filter((r) => r.kind === "inherits"),
    (r) => r.from,
  );
  return citeScopes(entry, compiled, indexPassages(entry), {
    scope: (id) => scopes.get(id),
    guards: (id) => inherited.get(id) ?? [],
  });
}

function citeScopes(
  entry: Entry,
  compiled: CompiledPrompt,
  { rows, markers, introductions }: ReturnType<typeof indexPassages>,
  find: {
    scope(id: string): PromptScope | undefined;
    guards(id: string): PromptRelation[];
  },
) {
  return (node: PromptNode): ScopeCitation[] | undefined => {
    const row = rows.get(node.source.line);
    if (
      !row ||
      !node.passage ||
      node.entryId !== entry.id ||
      node.parent !== row.scope.id ||
      (entry.kind === "instructions" && /#section@[1-9]\d*$/.test(entry.id)) ||
      compiled.coverage.holes
    )
      return;
    if (node.start < row.index || node.end > row.index + row.line.length || row.heading) return;
    const chain: Passage[] = [];
    let active = row.scope;
    if (!isDeepStrictEqual(find.scope(active.id), active)) return;
    for (let part = row.enclosing; part; part = part.enclosing) {
      if (part.scope !== active) {
        if (part.scope.id !== active.parent) return;
        active = part.scope;
      }
      chain.push(part);
    }
    if (active.parent !== undefined) return;
    const guards = find.guards(node.id);
    if (guards.length !== row.guards.length || guards.some((r, i) => r.to !== row.guards[i].id))
      return;
    const citations: ScopeCitation[] = [];
    const activeMarkers = new Set(row.listItems);
    const activeLeads = new Set(row.listItems.flatMap((owner) => introductions.get(owner) ?? []));
    if ([...activeLeads].some((lead) => !chain.includes(lead))) return;
    const ledItems = new Set<number>();
    for (const part of chain)
      if (
        activeLeads.has(part) ||
        part.heading ||
        (part.scope.guarded && part.scope.start === part.index)
      )
        for (const owner of part.listItems) ledItems.add(owner);
    for (const owner of activeMarkers) {
      const marker = markers.get(owner);
      if (!marker?.list || !isDeepStrictEqual(find.scope(marker.scope.id), marker.scope)) return;
      const { list, source, index } = marker;
      const text = list.trim();
      const start = owner + list.indexOf(text);
      if (!entry.text.startsWith(text, start)) return;
      citations.push({
        kind: "list",
        text,
        start,
        end: start + text.length,
        guarded: false,
        source: { ...source, column: source.column + start - index },
      });
    }
    for (const part of chain) {
      const { source, index, line, scope } = part;
      // Scope IDs contain offsets. Equal-width edits can leave every ID unchanged.
      if (!isDeepStrictEqual(find.scope(scope.id), scope)) return;
      const guarded = scope.guarded && scope.start === index;
      if (!part.heading && !activeLeads.has(part) && !guarded) {
        if (part.introducesList && scope.start !== index && !activeMarkers.has(part.rowIndex))
          continue;
        if (
          scope !== row.scope &&
          (!activeMarkers.has(part.rowIndex) || !ledItems.has(part.rowIndex))
        )
          return;
        continue;
      }
      const { intro, ambiguous } = proseGuard(part);
      const text = intro?.text ?? line;
      const start = index + (intro?.start ?? 0);
      if (
        !text ||
        ambiguous ||
        !entry.text.startsWith(text, start) ||
        /\uFFFC|\{\{|\$\{/.test(text)
      )
        return;
      const [sentence, extra] = proseSentences(text);
      if (!sentence || extra || sentence.start + sentence.text.length !== text.length) return;
      citations.push({
        kind: part.heading ? "heading" : "lead",
        text,
        start,
        end: start + text.length,
        source: { ...source, column: source.column + start - index },
        guarded,
        condition: guarded && scope.condition ? { ...scope.condition } : undefined,
      });
    }
    return citations.sort((left, right) => left.start - right.start);
  };
}

const indexed = new WeakMap<
  CompiledPrompt,
  { key: unknown[]; index: ReturnType<typeof indexPassages> }
>();

export function scopeContext(entry: Entry, compiled: CompiledPrompt, node: PromptNode) {
  if (!hasLiteralSource(entry)) return;
  const { id, kind, text, holes, branches, source } = entry;
  const key = [id, kind, text, holes, branches?.length, source.path, source.line, source.column];
  let cached = indexed.get(compiled);
  if (!cached?.key.every((value, i) => value === key[i])) {
    cached = { key, index: indexPassages(entry) };
    indexed.set(compiled, cached);
  }
  // Callers can edit the compiled prompt between calls, so only the parsed text is reused.
  return citeScopes(entry, compiled, cached.index, {
    scope: (id) => compiled.scopes.findLast((scope) => scope.id === id),
    guards: (id) => compiled.relations.filter((r) => r.kind === "inherits" && r.from === id),
  })(node);
}
