import type { Entry, Location } from "./catalog.ts";
import {
  headerCondition,
  isActionVerb,
  proseRows,
  proseSentences,
  startsWithGuard,
  type ClauseCondition,
  type ProseRow,
} from "./clauses.ts";
import type { CompiledPrompt, DirectiveNode, PromptNode } from "./compiler.ts";
import { uncertainList } from "./modal.ts";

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

export const unsupportedScope =
  /\b(?:only\s+(?:if|when|while|after|before)|s[oó]lo\s+(?:si|cuando|mientras|después de|antes de)|for (?:each|every)|(?:para|por) cada)\b/i;

function columns(prefix: string) {
  let width = 0;
  for (const char of prefix) width += char === "\t" ? 4 - (width % 4) : 1;
  return width;
}

interface ListItem {
  start: number;
  indent: number;
  dependent: boolean;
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
}

export function promptContext(entry: Entry) {
  const scopes: PromptScope[] = [];
  const passages = new Map<number, Passage>();
  const stack: {
    scope: PromptScope;
    depth: number;
    lead: boolean;
    owner?: number;
    ownsItem: boolean;
  }[] = [];
  let previous: Passage | undefined;
  let holes = 0;
  const rows = proseRows(entry, true);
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
      if (owner) owner.dependent = true;
      continue;
    }
    const { heading, list, index, line, source, explicitListDepth, rowIndex } = row;
    const lead = row.introducesList;
    const sentences = lead && !heading ? Array.from(proseSentences(line)) : [];
    const lastSentence = sentences.at(-1);
    const intro = sentences.length > 1 ? lastSentence : undefined;
    const ambiguousBoundary = lastSentence?.ambiguousBoundary;
    const title = (intro?.text ?? line)
      .normalize()
      .replaceAll("**", "")
      .replace(/\s+/g, " ")
      .trim();
    const unsupported =
      unsupportedScope.test(title) ||
      /^(?:before|after|until|antes de|después de|hasta que) /i.test(title);
    const guarded =
      (lead && (ambiguousBoundary || uncertainList(title))) ||
      ((!!heading || /[,:]$/.test(title)) &&
        (unsupported ||
          startsWithGuard(title) ||
          /^(?:else|otherwise|en otro caso|de lo contrario)\b/i.test(title)));
    const header = !!heading || guarded;
    const listItems = guarded && explicitListDepth !== undefined
      ? row.listItems.slice(0, explicitListDepth)
      : row.listItems;
    const owner = listItems.at(-1);
    while (items.length && !listItems.includes(items.at(-1)!.start)) items.pop();
    let item = items.at(-1);
    if (item) item.dependent = true;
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
        guarded && !ambiguousBoundary && !unsupported && !referenceCue(title, true)
          ? headerCondition(title)
          : undefined,
    };
    if (prior) {
      scope.text += "\n" + (item ? indent : "") + line;
      scope.end = index + line.length;
    } else scopes.push(scope);
    const guards = stack.map((item) => item.scope).filter((s) => s.guarded);
    const continues = !!prior && !/[.!?;](?:\*\*)?$/.test(prior.line);
    if (continues) prior.wraps = true;
    if (list) {
      const prefix = /^[ \t]*(?:[-+*•]|\d+[.)])([ \t]+)/.exec(list)!;
      const width = columns(prefix[0]);
      const markerEnd = columns(prefix[0].slice(0, -prefix[1].length));
      item = {
        start: rowIndex,
        indent: width - markerEnd <= 4 ? width : markerEnd + 1,
        dependent: stack.some((s) => s.lead),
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
    };
    if (item) item.last = previous;
    passages.set(source.line, previous);
    if (header || list || lead) stack.push({ scope, depth, lead, owner, ownsItem: owner === rowIndex });
    if (!heading) holes += line.match(/\{\{|\$\{/g)?.length ?? 0;
  }
  return { scopes, passages, holes };
}

export function attachedObject(command: string) {
  const match = /^(\p{L}+?)(lo|la|los|las)(?= |$)/iu.exec(command);
  if (!match) return;
  const stem = match[1].toLowerCase();
  const verb = isActionVerb(stem) ? stem : stem.normalize("NFD").replace("\u0301", "").normalize();
  if (isActionVerb(verb))
    return { verb, pronoun: match[2].toLowerCase(), rest: command.slice(match[0].length) };
}

export function referenceCue(sentence: string, previous: boolean) {
  const text = sentence
    .normalize()
    .replaceAll("**", "")
    .replace(/[.!;]$/, "");
  const command = text.replace(/^(?:si|cuando) [^,:]+,\s+/i, "");
  const clitic = /^(?:no|nunca|ni) (?:lo|la|los|las) (\p{L}+)/iu.exec(command);
  if (
    (clitic && isActionVerb(clitic[1])) ||
    attachedObject(command.replace(/^(?:no debes|debes|nunca) /i, ""))
  )
    return "imperative";
  if (
    clitic ||
    /\b(?:it|them|do the same|lo mismo|lo anterior|eso|esto|aquello)\b/i.test(text) ||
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
  const match = /^\p{L}+ ((the|el|la|los|las) (?:[A-Z]{2,} )?(\p{L}+))$/u.exec(action);
  if (!match) return;
  const [, object, article, noun] = match;
  const pronoun =
    article === "the" ? objectPronoun(noun) : article === "el" ? "lo" : article;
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
  const { pronoun } = target;
  if (pronoun === "it" || pronoun === "them")
    return action?.slice(action.indexOf(" ") + 1) === pronoun;
  if (referenceCue(text, true) !== "imperative") return false;
  const clitic = /^(?:(?:no|nunca) (lo|la|los|las) \p{L}+|\p{L}+?(lo|la|los|las))[.!;]?$/iu.exec(
    text,
  );
  return clitic && (clitic[1] ?? clitic[2]).toLowerCase() === pronoun;
}

export function readingContext(compiled: CompiledPrompt, node: PromptNode) {
  const scope = compiled.scopes.find((s) => s.id === node.parent);
  if (!scope) return { context: "", independent: false };
  let headings = "";
  for (let id = scope.parent; id;) {
    const parent = compiled.scopes.find((s) => s.id === id)!;
    headings = parent.text + "\n" + headings;
    id = parent.parent;
  }
  headings = headings.slice(0, 512);
  const candidate = compiled.relations.find((r) => r.kind === "candidate" && r.from === node.id);
  if (candidate) {
    const prior = compiled.nodes.find((n) => n.id === candidate.to)!;
    headings += compiled.scopes.find((s) => s.id === prior.parent)!.text.slice(0, 512) + "\n\n";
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
