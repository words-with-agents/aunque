#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Diagnostic, formatDiagnostic } from "nostics";
import { doctor } from "./doctor.ts";
import { scan } from "./scan.ts";
import { parseArgs } from "node:util";
import { audit, auditRevision, auditConversation, InvalidTurn } from "./audit.ts";

function read(path: string) {
  return readFileSync(path === "-" ? 0 : path, "utf8");
}

function readInventory(path?: string) {
  if (path === "-" || path === "") throw new TypeError();
  return path ? read(path).split(/\r?\n/).filter(Boolean) : undefined;
}

function inspect(command: string, args: string[]) {
  if (command === "turns") {
    if (args.length) throw new TypeError();
    return auditConversation(read("-"));
  }
  if (args.filter((a) => a === "-").length > 1) throw new TypeError();
  if (command === "doctor") {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        semantics: { type: "boolean" },
        triage: { type: "boolean" },
        context: { type: "boolean" },
        lean: { type: "boolean" },
        project: { type: "boolean" },
        inventory: { type: "string" },
        complete: { type: "boolean" },
      },
    });
    if (!positionals.length) throw new TypeError();
    return doctor(
      positionals.map((path) => ({ path, text: read(path) })),
      {
        semantics: values.semantics ? {} : undefined,
        triage: values.triage,
        context: values.context,
        project: values.project,
        inventory: readInventory(values.inventory),
        complete: values.complete,
        lean: values.lean ? process.env.LEAN || "lean" : undefined,
      },
    );
  }
  if (command === "compare") {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { tokens: { type: "string" } },
    });
    if (positionals.length !== 2) throw new TypeError();
    const tokens = values.tokens === undefined ? undefined : Number(values.tokens);
    if (tokens !== undefined && (!Number.isSafeInteger(tokens) || tokens <= 0))
      throw new TypeError();
    return auditRevision(read(positionals[0]), read(positionals[1]), { tokens });
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      complete: { type: "boolean" },
      inventory: { type: "string" },
    },
  });
  if (!positionals.length) throw new TypeError();
  const inventory = readInventory(values.inventory);
  return audit(
    positionals.map((path) => ({ path, text: read(path) })),
    { inventory, complete: values.complete },
  );
}

const paths = process.argv.slice(2);
const [command, ...args] = paths;
if (command === "--help") {
  console.log(`prompts <files...>
prompts doctor [--semantics] [--triage] [--context] [--lean] [--project] [--complete --inventory <paths.txt>] <files...>
prompts audit [--complete] [--inventory <paths.txt>] <files...>
prompts turns < conversation.jsonl
prompts compare [--tokens <count>] <before> <after>
Use - once for stdin in doctor, audit or compare. Only pass --complete with a complete inventory.`);
} else if (
  command === "doctor" ||
  command === "turns" ||
  command === "audit" ||
  command === "compare"
) {
  try {
    const report = inspect(command, args);
    console.log(JSON.stringify(report));
    if (
      "logic" in report &&
      (report.logic.lean === "unavailable" || report.logic.lean === "failed")
    )
      process.exitCode = 2;
    else if (report.diagnostics.some((d) => d.severity === "error")) process.exitCode = 1;
  } catch (error) {
    const failure =
      error instanceof InvalidTurn
        ? { code: "turn.invalid", line: error.line, message: error.message }
        : { code: "input.invalid", message: "Check the command options and explicit input files." };
    console.log(JSON.stringify({ error: failure }));
    process.exitCode = 2;
  }
} else if (!paths.length) {
  console.error("Usage: prompts <file> ...");
  process.exitCode = 2;
} else {
  const files = [];
  for (const path of paths) {
    try {
      files.push({ path, text: readFileSync(path, "utf8") });
    } catch {
      console.error("Cannot read input file:", path);
      process.exitCode = 2;
    }
  }
  const { entries, diagnostics } = scan(files);
  for (const { code, message, severity, source } of diagnostics) {
    const { path, line, column } = source;
    console.error(
      formatDiagnostic(
        new Diagnostic<undefined>({
          code,
          why: message,
          sources: [path + ":" + line + ":" + column],
        }),
      ),
    );
    if (severity === "error") process.exitCode ||= 1;
  }
  console.log(
    JSON.stringify({
      entries: entries.length,
      partial: entries.filter((e) => e.holes).length,
      diagnostics: diagnostics.length,
    }),
  );
}
