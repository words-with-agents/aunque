import { createRequire } from "node:module";
import type tsTypes from "typescript";
import { loadYaml } from "./parsers.ts";
import { add, locate, report, type Source, type Catalog, type Branch } from "./catalog.ts";

const require = createRequire(import.meta.url);
type TS = typeof tsTypes;

const compilerOptions: tsTypes.CompilerOptions = {
  noLib: true,
  noResolve: true,
  allowJs: true,
  types: [],
};

let tsMod: TS | undefined;
let compilerHost: tsTypes.CompilerHost | undefined;
let activeTree: tsTypes.SourceFile | undefined;

function loadTypeScript(): TS {
  if (!tsMod) {
    tsMod = require(import.meta.url.endsWith(".ts") ? "typescript" : "./typescript.cjs");
    compilerHost = tsMod!.createCompilerHost(compilerOptions);
    compilerHost.getSourceFile = () => activeTree;
    compilerHost.readFile = () => undefined;
    compilerHost.fileExists = () => false;
    // noResolve still looks up every import on disk before dropping the result.
    compilerHost.resolveModuleNameLiterals = (names) =>
      names.map(() => ({ resolvedModule: undefined }));
  }
  return tsMod!;
}

/** Runtime tag for author-owned templates. The scanner never invokes it. */
export function prompt(strings: TemplateStringsArray, ...values: unknown[]) {
  return strings.reduce((out, part, i) => out + (i ? String(values[i - 1]) : "") + part, "");
}

function read(ts: TS, node: tsTypes.Expression) {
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
const promptKeys = new Set(["title", "description", "instructions", "prompt", "system"]);

const jsFile = /\.[cm]?jsx?$/i;

export function code(file: Source, catalog: Catalog) {
  const ts = loadTypeScript();
  // TypeScript keeps parser diagnostics internal, so allow versions that omit them.
  const tree: tsTypes.SourceFile & {
    parseDiagnostics?: readonly tsTypes.DiagnosticWithLocation[];
  } = ts.createSourceFile(file.path, file.text, ts.ScriptTarget.Latest, true);
  let program: tsTypes.Program | undefined;
  let checker: tsTypes.TypeChecker | undefined;
  const ensureProgram = () => {
    if (!program) {
      activeTree = tree;
      program = ts.createProgram([file.path], compilerOptions, compilerHost!);
      activeTree = undefined;
    }
    return program;
  };
  const parseDiagnostics = jsFile.test(file.path)
    ? ensureProgram().getSyntacticDiagnostics(tree)
    : (tree.parseDiagnostics ?? ensureProgram().getSyntacticDiagnostics(tree));
  for (const error of parseDiagnostics)
    report(catalog, locate(file, error.start ?? 0), "code.syntax", "Cannot parse this source.");
  // An escape such as p\u0072ompt can spell the name without containing it.
  const mayNamePrompt = /prompt|\\/.test(file.text);
  function tagged(n: tsTypes.TaggedTemplateExpression) {
    if (!mayNamePrompt) return false;
    checker ??= ensureProgram().getTypeChecker();
    const decl = checker.getSymbolAtLocation(n.tag)?.declarations?.[0];
    if (!decl) return ts.isIdentifier(n.tag) && n.tag.text === "prompt";
    return ts.isImportSpecifier(decl) && (decl.propertyName ?? decl.name).text === "prompt";
  }
  const consumed = new Set<tsTypes.Node>();
  function emit(node: tsTypes.Expression, kind: string, branches: Branch[] = []) {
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
    const value = read(ts, node);
    const start = node.getStart(tree);
    add(catalog, file, kind, kind + "@" + start, value.text, start, value.holes, branches);
  }
  function returns(node: tsTypes.Node) {
    if (ts.isReturnStatement(node) && node.expression) emit(node.expression, "response");
    else if (!ts.isFunctionLike(node)) ts.forEachChild(node, returns);
  }
  function visit(node: tsTypes.Node) {
    if (consumed.has(node)) return;
    if (ts.isTaggedTemplateExpression(node) && tagged(node)) {
      emit(node.template, "prompt");
      return;
    }
    if (ts.isCallExpression(node)) {
      const first = node.arguments[0];
      if (first) {
        const expr = node.expression;
        if (ts.isPropertyAccessExpression(expr)) {
          const prop = expr.name.text;
          if (
            prop === "describe" ||
            (prop === "description" && ts.isIdentifier(expr.expression) && expr.expression.text === "v")
          ) {
            emit(first, "field");
            visit(expr);
            return;
          }
        } else if (
          ts.isIdentifier(expr) &&
          builders.has(expr.text) &&
          ts.isObjectLiteralExpression(first)
        ) {
          const name = expr.text;
          for (const prop of first.properties) {
            if (!ts.isPropertyAssignment(prop)) continue;
            const key =
              ts.isIdentifier(prop.name) || ts.isStringLiteralLike(prop.name)
                ? prop.name.text
                : prop.name.getText(tree).replace(/^['"]|['"]$/g, "");
            const value = prop.initializer;
            if (promptKeys.has(key)) emit(value, key);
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
    }
    ts.forEachChild(node, visit);
  }
  visit(tree);
}

export function workflow(file: Source, catalog: Catalog) {
  const { parseDocument, isMap, isSeq, isScalar } = loadYaml();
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
