#!/usr/bin/env node
import { sourcePath } from "./source-path.ts";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { join, normalize, resolve } from "node:path";
import { parseArgs } from "node:util";

/** A mistake in the command line, safe to print: it holds no file content and no server reply. */
class UsageError extends Error {}

/** What to print for an error. Anything else may hold a secret or a model reply, so it stays generic. */
function explain(error: unknown, generic: string) {
  if (error instanceof UsageError) return `${error.message} Run \`aunque --help\`.`;
  if (!(error instanceof Error) || !("code" in error)) return generic;
  if (error.code === "ENOENT") return "One of the files you named does not exist. Check the paths.";
  // Node can quote a filename in an unknown option or in a follow-up suggestion.
  if (error.code === "ERR_PARSE_ARGS_UNKNOWN_OPTION") {
    const option =
      /^Unknown option '(-{1,2}[a-zA-Z][a-zA-Z0-9-]*)'(?:$|\. To specify a positional argument )/.exec(
        error.message,
      );
    if (option) return `Unknown option '${option[1]}'. Run \`aunque --help\`.`;
    return "Unknown option. Put -- before a filename that starts with a dash.";
  }
  if (error.code === "ERR_PARSE_ARGS_INVALID_OPTION_VALUE") {
    const detail =
      /^Option '--[a-z-]+(?: <value>)?' (?:argument missing|argument is ambiguous|does not take an argument)/.exec(
        error.message,
      );
    return `${detail?.[0] ?? "Invalid option value"}. Run \`aunque --help\`.`;
  }
  return generic;
}

function read(path: string) {
  return readFileSync(path === "-" ? 0 : path, "utf8");
}

function isReadableFile(path: string) {
  try {
    accessSync(path, constants.R_OK);
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

/** The AGENTS.md or CLAUDE.md that covers this folder: the nearest one, up to the repository root. */
function nearestInstructions() {
  for (let folder = "."; ; folder = join(folder, "..")) {
    const found = ["AGENTS.md", "CLAUDE.md"]
      .map((name) => join(folder, name))
      .find(isReadableFile);
    if (found || existsSync(join(folder, ".git")) || resolve(folder) === resolve(folder, ".."))
      return found;
  }
}

function uniquePaths(paths: string[], allowStdin = false) {
  const seen = new Set<string | null>();
  return paths.filter((path) => {
    const key = allowStdin && path === "-" ? null : normalize(path);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function readSources(paths: string[], command: string) {
  const unique = uniquePaths(paths, true);
  if (new Set(unique.map(sourcePath)).size !== unique.length)
    throw new UsageError("Different inputs share a report path. Supply each file once.");
  if (command !== "audit" && unique.length !== paths.length)
    throw new UsageError("Supply each file once.");
  return unique.map((path) => ({ path, text: read(path) }));
}

function readSameActions(path?: string) {
  if (path === "-" || path === "") throw new UsageError("--same-actions takes a file path.");
  return path ? JSON.parse(read(path)) : undefined;
}

function readInventory(path?: string) {
  if (path === "-" || path === "") throw new UsageError("--inventory takes a file path.");
  return path ? read(path).split(/\r?\n/).filter(Boolean) : undefined;
}

const readerOptions = {
  consent: { type: "boolean" },
  reader: { type: "string" },
  "base-url": { type: "string" },
  model: { type: "string" },
  "allow-remote": { type: "boolean" },
} as const;

process.stdout.on("error", (error: NodeJS.ErrnoException) => {
  if (error.code === "EPIPE") process.exit(141);
  throw error;
});

interface ReaderValues {
  consent?: boolean;
  reader?: string;
  "base-url"?: string;
  model?: string;
  "allow-remote"?: boolean;
}

async function consentedReader(values: ReaderValues, maxCalls: number, maxOutputTokens?: number) {
  const { reader, model, "base-url": baseUrl } = values;
  if (reader !== "claude" && reader !== "codex" && reader !== "local")
    throw new UsageError("Add --reader claude, --reader codex or --reader local.");
  if (!values.consent)
    throw new UsageError("Add --consent: this command sends your files to the reader.");
  if (reader === "local") {
    if (!baseUrl || !model)
      throw new UsageError("--reader local needs --base-url <url> and --model <name>.");
    const { localReader } = await import("./local.ts");
    return localReader({
      baseUrl,
      model,
      maxCalls,
      maxOutputTokens,
      allowRemote: values["allow-remote"] || undefined,
    });
  }
  if (baseUrl || model || values["allow-remote"])
    throw new UsageError("--base-url, --model and --allow-remote only go with --reader local.");
  const { subscriptionReader, stopSubscriptionReaders } = await import("./subscription.ts");
  process.once("exit", stopSubscriptionReaders);
  process.once("SIGINT", () => process.exit(130));
  process.once("SIGTERM", () => process.exit(143));
  process.once("SIGHUP", () => process.exit(129));
  return subscriptionReader(reader, maxCalls, maxOutputTokens);
}

const notes = new Map([
  ["missing", "may be missing"],
  ["qualifier", "lost a qualifier"],
  ["condition", "lost a condition"],
  ["force", "may be stricter now"],
]);

/** Prints the suggested file on stdout and what to check on stderr. Never writes the input. */
async function compact(args: string[]) {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: readerOptions,
  });
  if (positionals.length !== 1) throw new UsageError("compact takes one file.");
  const [path] = positionals;
  const text = read(path);
  const [{ compactPrompt }, reader] = await Promise.all([
    import("./compact.ts"),
    // The reply holds the whole file. Haiku 5.5 used 25,878 tokens on a file of 23,000 characters.
    // Local servers reject a limit above their context size.
    consentedReader(values, 1, values.reader === "local" ? 16384 : 65536),
  ]);
  const result = await compactPrompt({ path, text }, { ...reader, consent: true });
  if (result.status !== "ok") {
    console.error("The reader returned no usable file. A long file can exceed its reply limit.");
    process.exitCode = 2;
    return;
  }
  process.stdout.write(result.text);
  for (const { kind, text: old, source, closest } of result.warnings) {
    console.error(`${path}:${source.line}:${source.column} ${notes.get(kind)}: ${old}`);
    if (closest) console.error(`  closest, new line ${closest.source.line}: ${closest.text}`);
  }
  console.error(
    `${text.length} characters before, ${result.text.length} after. Passages to check: ${result.warnings.length}.`,
  );
}

async function inspect(command: string, args: string[]) {
  if (command === "turns") {
    const { positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: { json: { type: "boolean" } },
    });
    if (positionals.length)
      throw new UsageError("turns takes no arguments: pipe the conversation in.");
    const { auditConversation } = await import("./audit.ts");
    return auditConversation(read("-"));
  }
  if (args.filter((a) => a === "-").length > 1) throw new UsageError("Use - for one input only.");
  if (command === "review") {
    const { values, positionals } = parseArgs({
      args,
      allowPositionals: true,
      options: {
        ...readerOptions,
        json: { type: "boolean" },
        "max-calls": { type: "string", default: "2" },
        "show-readings": { type: "boolean" },
        project: { type: "boolean" },
        lean: { type: "boolean" },
        "same-actions": { type: "string" },
        "suggest-actions": { type: "boolean" },
      },
    });
    if (!positionals.length) throw new UsageError("review needs at least one file.");
    const maxCalls = Number(values["max-calls"]);
    const [{ reviewSources }, reader] = await Promise.all([
      import("./review.ts"),
      consentedReader(values, maxCalls),
    ]);
    return reviewSources(
      readSources(positionals, command),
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
        json: { type: "boolean" },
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
    if (!positionals.length) throw new UsageError("doctor needs at least one file.");
    const { doctor } = await import("./doctor.ts");
    return doctor(
      readSources(positionals, command),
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
      options: { json: { type: "boolean" }, tokens: { type: "string" } },
    });
    if (positionals.length !== 2)
      throw new UsageError("compare takes two files: <before> <after>.");
    const tokens = values.tokens === undefined ? undefined : Number(values.tokens);
    if (tokens !== undefined && (!Number.isSafeInteger(tokens) || tokens <= 0))
      throw new UsageError("--tokens takes a positive whole number.");
    const { auditRevision } = await import("./audit.ts");
    return auditRevision(read(positionals[0]), read(positionals[1]), { tokens });
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean" },
      complete: { type: "boolean" },
      inventory: { type: "string" },
    },
  });
  if (!positionals.length) throw new UsageError("audit needs at least one file.");
  const inventory = readInventory(values.inventory);
  const { audit } = await import("./audit.ts");
  return audit(
    readSources(positionals, command),
    { inventory, complete: values.complete },
  );
}

const helpText = `aunque <files...> [--json]
aunque review --reader <claude|codex> --consent [--max-calls <count>]
  [--show-readings] [--lean] [--project] [--same-actions <file.json>]
  [--suggest-actions] [--json] <files...>
aunque review --reader local --base-url <url> --model <name> [--allow-remote]
  --consent [--max-calls <count>] [--show-readings] [--lean] [--project]
  [--same-actions <file.json>] [--suggest-actions] [--json] <files...>
aunque doctor [--semantics] [--triage] [--context] [--lean] [--project]
  [--same-actions <file.json>] [--complete --inventory <paths.txt>] [--json]
  <files...>
aunque audit [--complete] [--inventory <paths.txt>] [--json] <files...>
aunque turns [--json] < conversation.jsonl
aunque compare [--tokens <count>] [--json] <before> <after>
aunque compact --reader <claude|codex> --consent <file>
aunque compact --reader local --base-url <url> --model <name> [--allow-remote]
  --consent <file>
Use - once for stdin in review, doctor, audit, compare or compact.
Only pass --complete with a complete inventory.`;

const subcommands = new Set(["review", "doctor", "turns", "audit", "compare", "compact"]);

function hasFlag(argv: string[], flag: string) {
  const stop = argv.indexOf("--");
  const head = stop === -1 ? argv : argv.slice(0, stop);
  return head.includes(flag);
}

function wantsHelp(argv: string[]) {
  return hasFlag(argv, "--help") || hasFlag(argv, "-h");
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
} else if (command === "compact") {
  try {
    await compact(args);
  } catch (error) {
    // Stdout is the new file, so failures stay on stderr.
    console.error(explain(error, "Check the command options and the input file."));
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
      message: explain(error, "Check the command options and explicit input files."),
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
  const found = nearestInstructions();
  console.error(
    found
      ? `Name the files to check. Run \`npx aunque doctor ${found}\` to find conflicts in that one.`
      : "No readable AGENTS.md or CLAUDE.md here. Write one, then run `npx aunque doctor AGENTS.md`.",
  );
  console.error("Run `npx aunque --help` for the other commands.");
  process.exitCode = 2;
} else {
  const wantsJson = hasFlag(paths, "--json");
  let positionals: string[] | undefined;
  try {
    ({ positionals } = parseArgs({
      args: paths,
      allowPositionals: true,
      options: { json: { type: "boolean" } },
    }));
  } catch (error) {
    const message = explain(error, "Check the command options and explicit input files.");
    if (wantsJson) console.log(JSON.stringify({ error: { code: "input.invalid", message } }));
    else console.error(message);
    process.exitCode = 2;
  }
  if (positionals !== undefined && positionals.length === 0) {
    const message = "Name the files to check. Run `aunque --help`.";
    if (wantsJson) console.log(JSON.stringify({ error: { code: "input.invalid", message } }));
    else console.error(message);
    process.exitCode = 2;
  }
  if (positionals && positionals.length > 0) {
    const files = [];
    let readError: { code: string; message: string } | undefined;
    for (const path of uniquePaths(positionals)) {
      try {
        files.push({ path, text: readFileSync(path, "utf8") });
      } catch {
        if (wantsJson) {
          readError = {
            code: "input.invalid",
            message: "Could not read one or more input files. Check paths and permissions.",
          };
        } else console.error("Cannot read input file:", path);
        process.exitCode = 2;
      }
    }
    if (files.length === 0) {
      if (readError) console.log(JSON.stringify({ error: readError }));
    } else {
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
          error: readError,
        }),
      );
    }
  }
}
