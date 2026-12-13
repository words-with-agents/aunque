import type { Entry, Location } from "./catalog.ts";
import {
  headerCondition,
  isActionVerb,
  proseRows,
  type ClauseCondition,
  type ProseRow,
} from "./clauses.ts";
import type { CompiledPrompt, DirectiveNode, PromptNode } from "./compiler.ts";
import { modal } from "./modal.ts";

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

export interface Passage extends ProseRow {
  item?: { indent: number; dependent: boolean; opaque?: "quote" | "code" };
  offset: number;
  continues: boolean;
  wraps?: boolean;
  scope: PromptScope;
  guards: PromptScope[];
  header: boolean;
}

export function promptContext(entry: Entry) {
  const scopes: PromptScope[] = [];
  const passages = new Map<number, Passage>();
  const stack: { scope: PromptScope; depth: number; lead: boolean }[] = [];
  let previous: Passage | undefined;
  let holes = 0;
  const rows = proseRows(entry, true);
  let next: ProseRow | undefined = rows.next().value;
  let item: Passage["item"];
  let number = entry.source.line;
  for (const raw of entry.text.split("\n")) {
    const row = next?.source.line === number++ ? next : undefined;
    if (row) next = rows.next().value;
    if (!raw.trim()) {
      if (item?.opaque === "quote") item.opaque = undefined;
      continue;
    }
    const indent = /^[ \t]*/.exec(raw)![0];
    const width = columns(indent);
    if (item && width >= item.indent && previous) {
      item.dependent = true;
      if (width >= item.indent + 4 || /^[ \t]*(?:`{3,}|~{3,})/.test(raw)) item.opaque = "code";
      else if (!row) item.opaque ??= raw.trimStart().startsWith(">") ? "quote" : "code";
      if (!row || item.opaque) continue;
      // Preserve masked continuation prose without compiling indented code as an action.
      if (width >= 4) {
        previous.scope.text += "\n" + (row.list ?? indent) + row.line;
        previous.scope.end = row.index + row.line.length;
        if (!/[.!?;](?:\*\*)?$/.test(previous.line)) previous.wraps = true;
        continue;
      }
    } else {
      item = undefined;
      if (!row || width >= 4) continue;
    }
    const { heading, list, index, line, source } = row;
    const adjacent =
      previous && (item || source.line === previous.source.line + 1) ? previous : undefined;
    const title = line.normalize().replaceAll("**", "").replace(/\s+/g, " ").trim();
    const unsupported =
      title.search(unsupportedScope) === 0 ||
      /^(?:before|after|until|antes de|después de|hasta que) /i.test(title);
    const lead = row.introducesList;
    const guarded =
      (lead &&
        modal.find(([, pattern]) => pattern.test(title.replace(/^you /i, "")))?.[0] ===
          "mustNot") ||
      ((!!heading || /[,:]$/.test(title)) &&
        (unsupported ||
          /^(?:(?:if|when|while|si|cuando|mientras|unless|without|sin|salvo que|salvo si|excepto si|except if|except when|a menos que) |else\b|otherwise\b|en otro caso\b|de lo contrario\b)/i.test(
            title,
          )));
    const header = !!heading || guarded;
    // At each indentation a standalone guard encloses the bullets at that indent.
    const depth = heading ? heading.length : 7 + row.indent * 2 + Number(!!list);
    if (header || list || (!adjacent && previous?.scope.kind === "list" && !previous.header)) {
      while (stack.length && stack.at(-1)!.depth >= depth) stack.pop();
    }
    const prior = !header && !list && adjacent && !adjacent.header ? adjacent : undefined;
    const scope: PromptScope = prior?.scope ?? {
      id: entry.id + "#scope@" + index,
      parent: stack.at(-1)?.scope.id,
      kind: heading ? "heading" : list || guarded ? "list" : "paragraph",
      source,
      start: index,
      end: index + line.length,
      text: (heading ? heading + " " : (list ?? "")) + line,
      guarded,
      condition:
        guarded && !unsupported && !referenceCue(title, true) ? headerCondition(title) : undefined,
    };
    if (prior) {
      scope.text += "\n" + (item ? indent : "") + line;
      scope.end = index + line.length;
    } else scopes.push(scope);
    const guards = stack.map((item) => item.scope).filter((s) => s.guarded);
    const continues = !!prior && !/[.!?;](?:\*\*)?$/.test(prior.line);
    if (continues) prior.wraps = true;
    if (list && !item)
      item = { indent: columns(list), dependent: stack.some((s) => s.lead) };
    previous = {
      ...row,
      item,
      scope,
      guards,
      header,
      offset: scope.text.length - line.length,
      continues,
    };
    passages.set(source.line, previous);
    if (header || list || lead) stack.push({ scope, depth, lead });
    if (!heading) holes += line.match(/\{\{|\$\{/g)?.length ?? 0;
  }
  return { scopes, passages, holes };
}

export function referenceCue(sentence: string, previous: boolean) {
  const text = sentence.replaceAll("**", "").replace(/[.!;]$/, "");
  const clitic = /^(?:no|nunca|ni) (?:lo|la|los|las) (\p{L}+)/iu.exec(text);
  const attached = /^(?:no debes |debes |nunca )?(\p{L}+?)(?:lo|la|los|las)(?: |$)/iu.exec(text);
  if (
    (clitic && isActionVerb(clitic[1])) ||
    (attached &&
      (isActionVerb(attached[1]) ||
        isActionVerb(attached[1].normalize("NFD").replace(/\p{M}/gu, ""))))
  )
    return "imperative";
  if (
    clitic ||
    /\b(?:it|them|do the same|lo mismo|lo anterior|eso|esto|aquello)\b/i.test(text) ||
    (previous && /\b(?:this|that|these|those)$/i.test(text))
  )
    return "pronoun";
}

export function directObject(action: string) {
  const match = /^\p{L}+ ((the|el|la|los|las) (?:[A-Z]{2,} )?(\p{L}+))$/u.exec(action);
  if (!match) return;
  const [, object, article, noun] = match;
  const pronoun =
    article === "the" ? (/s$/i.test(noun) ? "them" : "it") : article === "el" ? "lo" : article;
  return { object, pronoun };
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
