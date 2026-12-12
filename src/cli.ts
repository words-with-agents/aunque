#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { Diagnostic, formatDiagnostic } from "nostics";
import { scan } from "./index.ts";

const paths = process.argv.slice(2);
if (!paths.length) {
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
