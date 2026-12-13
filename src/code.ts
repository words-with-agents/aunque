import ts from "typescript";
import { parseDocument, isMap, isSeq, isScalar } from "yaml";
import { add, locate, report, type Source, type Catalog, type Branch } from "./catalog.ts";

/** Runtime tag for author-owned templates. The scanner never invokes it. */
export function prompt(strings: TemplateStringsArray, ...values: unknown[]) {
  return strings.reduce((out, part, i) => out + (i ? String(values[i - 1]) : "") + part, "");
}

function read(node: ts.Expression) {
  if (ts.isStringLiteralLike(node)) return { text: node.text, holes: 0 };
  if (ts.isTemplateExpression(node))
    return {
      text: node.head.text + node.templateSpans.map((s) => "{{…}}" + s.literal.text).join(""),
      holes: node.templateSpans.length,
    };
  if (
    ts.isCallExpression(node) &&
    ts.isPropertyAccessExpression(node.expression) &&
    node.expression.name.text === "join"
  ) {
    const array = node.expression.expression;
    const items = ts.isArrayLiteralExpression(array) ? [...array.elements] : undefined;
    const [separator] = node.arguments;
    if (
      items &&
      items.every((item) => ts.isStringLiteralLike(item)) &&
      separator &&
      ts.isStringLiteralLike(separator)
    ) {
      return { text: items.map((x) => x.text).join(separator.text), holes: 0 };
    }
  }
  return { text: "{{…}}", holes: 1 };
}

const builders = new Set([
  "defineMcpTool",
  "defineMcpPrompt",
  "createMcpHandler",
  "defineAgent",
  "generateText",
  "streamText",
]);
export function code(file: Source, catalog: Catalog) {
  const tree = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true);
  const options = { noLib: true, noResolve: true, allowJs: true, types: [] };
  const host = ts.createCompilerHost(options);
  host.getSourceFile = () => tree;
  host.readFile = () => undefined;
  host.fileExists = () => false;
  const program = ts.createProgram([file.path], options, host);
  const checker = program.getTypeChecker();
  for (const error of program.getSyntacticDiagnostics(tree))
    report(catalog, locate(file, error.start ?? 0), "code.syntax", "Cannot parse this source.");
  function tagged(n: ts.TaggedTemplateExpression) {
    const decl = checker.getSymbolAtLocation(n.tag)?.declarations?.[0];
    if (!decl) return ts.isIdentifier(n.tag) && n.tag.text === "prompt";
    return ts.isImportSpecifier(decl) && (decl.propertyName ?? decl.name).text === "prompt";
  }
  const consumed = new Set<ts.Node>();
  function emit(node: ts.Expression, kind: string, branches: Branch[] = []) {
    consumed.add(node);
    while (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isTypeAssertionExpression(node) ||
      ts.isNonNullExpression(node)
    )
      node = node.expression;
    if (ts.isConditionalExpression(node)) {
      const source = locate(file, node.condition.getStart(tree));
      emit(node.whenTrue, kind, [...branches, { source, when: true }]);
      emit(node.whenFalse, kind, [...branches, { source, when: false }]);
      return;
    }
    if (ts.isTaggedTemplateExpression(node) && tagged(node)) node = node.template;
    const value = read(node);
    const start = node.getStart(tree);
    add(catalog, file, kind, kind + "@" + start, value.text, start, value.holes, branches);
  }
  function returns(node: ts.Node) {
    if (ts.isReturnStatement(node) && node.expression) emit(node.expression, "response");
    else if (!ts.isFunctionLike(node)) ts.forEachChild(node, returns);
  }
  function visit(node: ts.Node) {
    if (consumed.has(node)) return;
    if (ts.isTaggedTemplateExpression(node) && tagged(node)) {
      emit(node.template, "prompt");
      return;
    }
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(tree);
      const first = node.arguments[0];
      if (first && (name === "v.description" || name.endsWith(".describe"))) {
        emit(first, "field");
        visit(node.expression);
        return;
      }
      if (first && builders.has(name) && ts.isObjectLiteralExpression(first)) {
        for (const prop of first.properties) {
          if (!ts.isPropertyAssignment(prop)) continue;
          const key = prop.name.getText(tree).replace(/^['"]|['"]$/g, "");
          const value = prop.initializer;
          if (["title", "description", "instructions", "prompt", "system"].includes(key)) {
            emit(value, key);
          }
          if (
            name === "defineMcpPrompt" &&
            key === "handler" &&
            (ts.isArrowFunction(value) || ts.isFunctionExpression(value))
          ) {
            if (ts.isBlock(value.body)) returns(value.body);
            else emit(value.body, "response");
          }
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

export function workflow(file: Source, catalog: Catalog) {
  const doc = parseDocument(file.text);
  const jobs = doc.get("jobs", true);
  if (doc.errors.length)
    return report(catalog, locate(file, 0), "workflow.syntax", "Cannot parse this workflow.");
  if (!isMap(jobs)) return;
  for (const { value } of jobs.items) {
    if (!isMap(value)) continue;
    const steps = value.get("steps", true);
    if (!isSeq(steps)) continue;
    for (const step of steps.items) {
      if (!isMap(step)) continue;
      const input = step.getIn(["with", "prompt"], true);
      if (!isScalar(input) || typeof input.value !== "string") continue;
      const start = input.range![0];
      let holes = 0;
      const text = input.value.replace(/\$\{\{[\s\S]*?\}\}/g, () => {
        holes++;
        return "{{…}}";
      });
      add(catalog, file, "workflow", "prompt@" + start, text, start, holes);
    }
  }
}
