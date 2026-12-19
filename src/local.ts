import { isIP } from "node:net";
import type { ReadingRuntimeOptions } from "./runtime.ts";

export interface LocalReaderOptions {
  /** Server root such as http://127.0.0.1:8080, without /v1. */
  baseUrl: string;
  model: string;
  maxCalls: number;
  maxOutputTokens?: number;
  timeoutMs?: number;
  /** Allow a host outside this machine. Selected text then leaves it. */
  allowRemote?: true;
}

function loopback(hostname: string) {
  const host = hostname.replace(/^\[|\]$/g, "");
  return (
    host === "localhost" || host === "::1" || (isIP(host) === 4 && host.split(".")[0] === "127")
  );
}

export function localReader({
  baseUrl,
  model,
  maxCalls,
  maxOutputTokens = 8192,
  timeoutMs = 180000,
  allowRemote,
}: LocalReaderOptions): ReadingRuntimeOptions {
  const url = new URL(baseUrl);
  if (url.protocol !== "http:" && url.protocol !== "https:")
    throw new TypeError("Use an http or https server URL.");
  if (!loopback(url.hostname) && allowRemote !== true)
    throw new TypeError("The server is not on this machine. Pass allowRemote to send text to it.");
  const endpoint = url.origin + url.pathname.replace(/\/+$/, "") + "/v1/chat/completions";
  return {
    models: { plan: model, classify: model, propose: model, challenge: model, escalate: model },
    maxCalls,
    maxTokens: maxCalls * 65536,
    maxOutputTokens,
    countTokens: (text) => Buffer.byteLength(text) + 256,
    async provide({ instructions, ...task }, limits) {
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: limits.model,
          temperature: 0,
          max_tokens: limits.maxOutputTokens,
          messages: [
            { role: "system", content: instructions },
            { role: "user", content: JSON.stringify(task) },
          ],
          response_format: {
            type: "json_schema",
            json_schema: { name: "reading", schema: task.responseSchema, strict: true },
          },
        }),
      });
      if (!response.ok) throw new Error("Reader unavailable.");
      const { choices, usage } = await response.json();
      if (choices?.length !== 1 || choices[0].finish_reason !== "stop")
        throw new Error("Unexpected reader response.");
      return {
        text: choices[0].message.content,
        usage: { input: usage.prompt_tokens, output: usage.completion_tokens },
      };
    },
  };
}
