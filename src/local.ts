import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { text } from "node:stream/consumers";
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

async function post(endpoint: string, body: string, signal: AbortSignal, allowRemote?: true) {
  const options = { method: "POST", headers: { "content-type": "application/json" }, signal };
  if (allowRemote === true) {
    const response = await fetch(endpoint, { ...options, body, redirect: "error" });
    if (!response.ok) throw new Error("Reader unavailable.");
    return response.json();
  }

  // A one-use agent bypasses process proxy settings. Node requests never follow redirects.
  const request = endpoint.startsWith("https:") ? httpsRequest : httpRequest;
  const response = await new Promise<IncomingMessage>((resolve, reject) => {
    request(endpoint, { ...options, agent: false }, resolve)
      .on("error", reject)
      .end(body);
  });
  if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300) {
    response.destroy();
    throw new Error("Reader unavailable.");
  }
  return JSON.parse(await text(response));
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
    // A server with one slot would let queued calls time out.
    sequential: true,
    models: { plan: model, classify: model, propose: model, challenge: model, escalate: model },
    maxCalls,
    maxTokens: maxCalls * 65536,
    maxOutputTokens,
    countTokens: (text) => Buffer.byteLength(text) + 256,
    async provide({ instructions, ...task }, limits) {
      const body = JSON.stringify({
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
      });
      const { choices, usage } = await post(
        endpoint,
        body,
        AbortSignal.timeout(timeoutMs),
        allowRemote,
      );
      if (choices?.length !== 1 || choices[0].finish_reason !== "stop")
        throw new Error("Unexpected reader response.");
      return {
        text: choices[0].message.content,
        usage: { input: usage.prompt_tokens, output: usage.completion_tokens },
      };
    },
  };
}
