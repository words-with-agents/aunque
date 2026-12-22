#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";

function read(path: string) {
  return readFileSync(path === "-" ? 0 : path, "utf8");
}

function readSameActions(path?: string) {
  if (path === "-" || path === "") throw new TypeError();
  return path ? JSON.parse(read(path)) : undefined;
}

function readInventory(path?: string) {
  if (path === "-" || path === "") throw new TypeError();
  return path ? read(path).split(/\r?\n/).filter(Boolean) : undefined;
}

async function inspect(command: string, args: string[]) {
  if (command === "turns") {
    if (args.length) throw new TypeError();
    const { auditConversation } = await import("./audit.ts");
    return auditConversation(read("-"));
  }
  if (args.filter((a) => a === "-").length > 1) throw new TypeError();
  if (command === "review") {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        consent: { type: "boolean" },
        reader: { type: "string" },
        "base-url": { type: "string" },
        model: { type: "string" },
        "allow-remote": { type: "boolean" },
        "max-calls": { type: "string", default: "2" },
        "show-readings": { type: "boolean" },
        project: { type: "boolean" },
        lean: { type: "boolean" },
        "same-actions": { type: "string" },
        "suggest-actions": { type: "boolean" },
      },
    });
    const maxCalls = Number(values["max-calls"]);
    const local = values.reader === "local";
    const subscription =
      values.reader === "claude" || values.reader === "codex" ? values.reader : undefined;
    if (
      !values.consent ||
      (local
        ? !values["base-url"] || !values.model
        : !subscription || values["base-url"] || values.model || values["allow-remote"])
    )
      throw new TypeError();
    const [{ reviewSources }, reader] = await Promise.all([
      import("./review.ts"),
      local
        ? import("./local.ts").then(({ localReader }) =>
            localReader({
              baseUrl: values["base-url"]!,
              model: values.model!,
              maxCalls,
              allowRemote: values["allow-remote"] || undefined,
            }),
          )
        : import("./subscription.ts").then(({ subscriptionReader }) =>
            subscriptionReader(subscription!, maxCalls),
          ),
    ]);
    return reviewSources(
      positionals.map((path) => ({ path, text: read(path) })),
      {
        ...reader,
        consent: true,
        project: values.project,
        showReadings: values["show-readings"],
        sameActions: readSameActions(values["same-actions"]),
        suggestActions: values["suggest-actions"],
        lean: values.lean ? process.env.LEAN || "lean" : undefined,
      },
    );
  }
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
        "same-actions": { type: "string" },
      },
    });
    if (!positionals.length) throw new TypeError();
    const { doctor } = await import("./doctor.ts");
    return doctor(
      positionals.map((path) => ({ path, text: read(path) })),
      {
        semantics: values.semantics ? {} : undefined,
        triage: values.triage,
        context: values.context,
        project: values.project,
        inventory: readInventory(values.inventory),
        complete: values.complete,
        sameActions: readSameActions(values["same-actions"]),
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
    const { auditRevision } = await import("./audit.ts");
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
  const { audit } = await import("./audit.ts");
  return audit(
    positionals.map((path) => ({ path, text: read(path) })),
    { inventory, complete: values.complete },
  );
}

const helpText = `aunque <files...>
aunque review --reader <claude|codex> --consent [--max-calls <count>] [--show-readings] [--lean] [--project] [--same-actions <file.json>] [--suggest-actions] <files...>
aunque review --reader local --base-url <url> --model <name> [--allow-remote] --consent [--max-calls <count>] [--show-readings] [--lean] [--project] [--same-actions <file.json>] [--suggest-actions] <files...>
aunque doctor [--semantics] [--triage] [--context] [--lean] [--project] [--same-actions <file.json>] [--complete --inventory <paths.txt>] <files...>
aunque audit [--complete] [--inventory <paths.txt>] <files...>
aunque turns < conversation.jsonl
aunque compare [--tokens <count>] <before> <after>
Use - once for stdin in review, doctor, audit or compare. Only pass --complete with a complete inventory.`;

const subcommands = new Set(["review", "doctor", "turns", "audit", "compare"]);

function wantsHelp(argv: string[]) {
  const stop = argv.indexOf("--");
  const head = stop === -1 ? argv : argv.slice(0, stop);
  return head.includes("--help") || head.includes("-h");
}

const paths = process.argv.slice(2);
const [command, ...args] = paths;
if (
  command === "--help" ||
  command === "-h" ||
  (command !== undefined && subcommands.has(command) && wantsHelp(args))
) {
  console.log(helpText);
} else if (paths.length === 1 && command === "--version") {
  const pkg: unknown = JSON.parse(
    readFileSync(new URL("../package.json", import.meta.url), "utf8"),
  );
  if (
    typeof pkg === "object" &&
    pkg !== null &&
    "version" in pkg &&
    typeof pkg.version === "string"
  ) {
    console.log(pkg.version);
  } else {
    console.error("Invalid version in package.json");
    process.exitCode = 2;
  }
} else if (command !== undefined && subcommands.has(command)) {
  try {
    const report = await inspect(command, args);
    console.log(JSON.stringify(report));
    const review = "hypothetical" in report;
    const logic = review ? report.hypothetical : "logic" in report ? report.logic : undefined;
    if (
      logic?.lean === "unavailable" ||
      logic?.lean === "failed" ||
      (review && report.trace.some((t) => t.status === "failed" || t.status === "budget"))
    )
      process.exitCode = 2;
    else if (
      (review ? report.hypothetical : report).diagnostics.some((d) => d.severity === "error")
    )
      process.exitCode = 1;
  } catch (error) {
    let failure: { code: string; line?: number; message: string } = {
      code: "input.invalid",
      message: "Check the command options and explicit input files.",
    };
    if (command === "turns") {
      const { InvalidTurn } = await import("./audit.ts");
      if (error instanceof InvalidTurn)
        failure = { code: "turn.invalid", line: error.line, message: error.message };
    }
    console.log(JSON.stringify({ error: failure }));
    process.exitCode = 2;
  }
} else if (!paths.length) {
  console.error("Usage: aunque <files...> (run aunque --help for commands)");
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
  const [{ scan }, { Diagnostic, formatDiagnostic }] = await Promise.all([
    import("./scan.ts"),
    import("nostics"),
  ]);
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
