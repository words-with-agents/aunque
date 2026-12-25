import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ReadingRuntimeOptions } from "./runtime.ts";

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
  return {
    models: { plan: model, classify: model, propose: model, challenge: model, escalate: model },
    maxCalls,
    maxTokens: maxCalls * 4 * maxOutputTokens,
    maxOutputTokens,
    countTokens: (text) => Buffer.byteLength(text) + 8192,
    async provide({ instructions, ...task }) {
      const cwd = mkdtempSync(join(tmpdir(), "aunque-"));
      function run(args: string[], input = "") {
        const result = spawnSync(reader, args, {
          cwd,
          env,
          input,
          encoding: "utf8",
          timeout: input ? 180000 : 15000,
          killSignal: "SIGKILL",
        });
        if (result.status !== 0) throw new Error("Reader unavailable.");
        return result;
      }
      try {
        const data = JSON.stringify(task);
        if (reader === "claude") {
          const auth = JSON.parse(run(["--safe-mode", "auth", "status", "--json"]).stdout);
          if (
            auth.loggedIn !== true ||
            auth.apiProvider !== "firstParty" ||
            !["oauth_token", "claude.ai"].includes(auth.authMethod)
          )
            throw new Error("Claude login required.");
          const result = JSON.parse(
            run(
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
            ).stdout,
          );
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
        const login = run(["login", "status"]);
        if (!/^Logged in using ChatGPT$/m.test(login.stderr + login.stdout))
          throw new Error("ChatGPT login required.");
        const output = run(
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
