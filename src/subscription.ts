import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { readingSessions, type ReadingRuntimeOptions } from "./runtime.ts";

const active = new Map<string, () => void>();

/** Called only by the CLI when it is about to exit. */
export function stopSubscriptionReaders() {
  for (const [cwd, stop] of active) {
    stop();
    rmSync(cwd, { recursive: true, force: true });
  }
}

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
  const signedIn = new WeakSet<object>();
  return {
    models: { plan: model, classify: model, propose: model, challenge: model, escalate: model },
    maxCalls,
    maxTokens: maxCalls * 4 * maxOutputTokens,
    maxOutputTokens,
    countTokens: (text) => Buffer.byteLength(text) + 8192,
    async provide({ instructions, ...task }, limits) {
      const { signal } = limits;
      const session = readingSessions.get(limits) ?? {};
      const cwd = mkdtempSync(join(tmpdir(), "aunque-"));
      async function run(args: string[], input = "") {
        signal?.throwIfAborted();
        // npm launchers may spawn a native reader. Give them a private POSIX process group.
        const grouped = process.platform !== "win32";
        const child = spawn(reader, args, { cwd, env, detached: grouped });
        let stopped = false;
        function stop() {
          if (stopped || !child.pid) return;
          stopped = true;
          if (grouped) {
            try {
              process.kill(-child.pid, "SIGKILL");
              return;
            } catch {
              // The group may already have exited.
            }
          } else if (process.env.SystemRoot) {
            const taskkill = join(process.env.SystemRoot, "System32", "taskkill.exe");
            if (spawnSync(taskkill, ["/PID", String(child.pid), "/T", "/F"]).status === 0) return;
          }
          child.kill("SIGKILL");
        }
        active.set(cwd, stop);
        const timer = setTimeout(stop, input ? 180000 : 15000);
        signal?.addEventListener("abort", stop, { once: true });
        try {
          const stdout: Buffer[] = [];
          const stderr: Buffer[] = [];
          for (const [stream, chunks] of [[child.stdout, stdout], [child.stderr, stderr]] as const) {
            let bytes = 0;
            stream.on("data", (chunk: Buffer) => {
              bytes += chunk.length;
              if (bytes > 1024 * 1024) stop();
              else chunks.push(chunk);
            });
            stream.on("error", stop);
          }
          child.stdin.on("error", () => {}).end(input);
          const code = await new Promise<number | null>((resolve, reject) => {
            child.on("error", reject);
            child.once("close", resolve);
          });
          if (stopped || code !== 0) throw new Error("Reader unavailable.");
          return { stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
        } finally {
          active.delete(cwd);
          clearTimeout(timer);
          signal?.removeEventListener("abort", stop);
        }
      }
      try {
        const data = JSON.stringify(task);
        if (reader === "claude") {
          if (!signedIn.has(session)) {
            const { stdout } = await run(["--safe-mode", "auth", "status", "--json"]);
            const auth = JSON.parse(stdout);
            if (
              auth.loggedIn !== true ||
              auth.apiProvider !== "firstParty" ||
              !["oauth_token", "claude.ai"].includes(auth.authMethod)
            )
              throw new Error("Claude login required.");
            signedIn.add(session);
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
        if (!signedIn.has(session)) {
          const login = await run(["login", "status"]);
          if (!/^Logged in using ChatGPT$/m.test(login.stderr + login.stdout))
            throw new Error("ChatGPT login required.");
          signedIn.add(session);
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
