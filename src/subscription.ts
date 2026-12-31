import { execFile } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { ReadingRuntimeOptions } from "./runtime.ts";

const exec = promisify(execFile);
const haiku = "claude-haiku-5-5";
const luna = "gpt-6-luna";

export function subscriptionReader(
  reader: "claude" | "codex",
  maxCalls: number,
  // A batch of 12 readings reached 8,683 output tokens with Haiku 5.5.
  maxOutputTokens = 16384,
): ReadingRuntimeOptions {
  if (reader !== "claude" && reader !== "codex") throw new TypeError("Select Claude or Codex.");
  const model = reader === "claude" ? haiku : luna;
  const env = { ...process.env };
  for (const key of Object.keys(env))
    if (/^(?:ANTHROPIC_|OPENAI_|AZURE_OPENAI_|CODEX_API_KEY|CLAUDE_CODE_USE_)/.test(key))
      delete env[key];
  Object.assign(env, {
    ANTHROPIC_DEFAULT_HAIKU_MODEL: haiku,
    ANTHROPIC_SMALL_FAST_MODEL: haiku,
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    CLAUDE_CODE_DISABLE_AUTO_TITLE: "1",
    CLAUDE_CODE_MAX_OUTPUT_TOKENS: String(maxOutputTokens),
  });
  let signedIn = false;
  return {
    models: { plan: model, classify: model, propose: model, challenge: model, escalate: model },
    maxCalls,
    maxTokens: maxCalls * 4 * maxOutputTokens,
    maxOutputTokens,
    countTokens: (text) => Buffer.byteLength(text) + 8192,
    async provide({ instructions, ...task }, { signal }) {
      const cwd = mkdtempSync(join(tmpdir(), "aunque-"));
      async function run(args: string[], input = "") {
        const running = exec(reader, args, {
          cwd,
          env,
          timeout: input ? 180000 : 15000,
          killSignal: "SIGKILL",
          signal,
        });
        // A reader can exit before it takes all the input. Its exit code decides.
        running.child.stdin!.on("error", () => {}).end(input);
        return running.catch(() => {
          throw new Error("Reader unavailable.");
        });
      }
      try {
        const data = JSON.stringify(task);
        if (reader === "claude") {
          if (!signedIn) {
            const { stdout } = await run(["--safe-mode", "auth", "status", "--json"]);
            const auth = JSON.parse(stdout);
            if (
              auth.loggedIn !== true ||
              auth.apiProvider !== "firstParty" ||
              !["oauth_token", "claude.ai"].includes(auth.authMethod)
            )
              throw new Error("Claude login required.");
            signedIn = true;
          }
          const { stdout } = await run(
            [
              "-p",
              "--name",
              "English readings",
              "--safe-mode",
              "--strict-mcp-config",
              "--tools",
              "",
              "--no-session-persistence",
              "--disable-slash-commands",
              "--model",
              model,
              "--output-format",
              "json",
              "--system-prompt",
              instructions,
            ],
            data,
          );
          const result = JSON.parse(stdout);
          const usage = result.modelUsage[model];
          if (result.is_error !== false || Object.keys(result.modelUsage).length !== 1 || !usage)
            throw new Error("Unexpected Claude response.");
          return {
            text: result.result,
            usage: {
              input:
                usage.inputTokens + usage.cacheReadInputTokens + usage.cacheCreationInputTokens,
              output: usage.outputTokens,
            },
          };
        }
        if (!signedIn) {
          const login = await run(["login", "status"]);
          if (!/^Logged in using ChatGPT$/m.test(login.stderr + login.stdout))
            throw new Error("ChatGPT login required.");
          signedIn = true;
        }
        const output = await run(
          [
            "exec",
            "--ephemeral",
            "--ignore-user-config",
            "--skip-git-repo-check",
            "--sandbox",
            "read-only",
            "--disable",
            "shell_tool",
            "--disable",
            "hooks",
            "-c",
            'forced_login_method="chatgpt"',
            "-c",
            'web_search="disabled"',
            "-m",
            model,
            "--json",
            "-",
          ],
          instructions + "\n" + data,
        );
        const events = output.stdout
          .trim()
          .split("\n")
          .map((line) => JSON.parse(line));
        const messages = events.filter(
          (e) => e.type === "item.completed" && e.item.type === "agent_message",
        );
        const last = events.at(-1);
        if (last?.type !== "turn.completed" || messages.length !== 1)
          throw new Error("Unexpected Codex response.");
        return {
          text: messages[0].item.text,
          usage: { input: last.usage.input_tokens, output: last.usage.output_tokens },
        };
      } finally {
        rmSync(cwd, { recursive: true, force: true });
      }
    },
  };
}
