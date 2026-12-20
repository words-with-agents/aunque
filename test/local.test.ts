import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import test from "node:test";
import { localReader, reviewSources } from "../src/index.ts";

const sources = [{ path: "AGENTS.md", text: "Publish the draft." }];
const rule = [
  {
    id: 0,
    directive: true,
    reading: { norm: "must", action: "publish the draft", conditions: [] },
  },
];

async function serve(replies: string[]) {
  const requests: { url?: string; body: any }[] = [];
  const server = createServer(async (req: IncomingMessage, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push({ url: req.url, body: JSON.parse(raw) });
    res.setHeader("content-type", "application/json");
    res.end(
      JSON.stringify({
        choices: [{ finish_reason: "stop", message: { content: replies.shift() } }],
        usage: { prompt_tokens: 100, completion_tokens: 20 },
      }),
    );
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  const baseUrl = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
  return { baseUrl, requests, close: () => server.close() };
}

test("asks a local server for the clause schema and reads two matching replies", async () => {
  const server = await serve([JSON.stringify(rule), JSON.stringify(rule)]);
  try {
    const report = await reviewSources(sources, {
      ...localReader({ baseUrl: server.baseUrl, model: "qwen", maxCalls: 2 }),
      consent: true,
    });
    assert.equal(report.results[0].status, "agreed");
    assert.deepEqual(
      report.trace.map((t) => [t.status, t.accounting, t.input, t.output]),
      [
        ["ok", "reported", 100, 20],
        ["ok", "reported", 100, 20],
      ],
    );
    assert.equal(server.requests.length, 2);
    for (const { url, body } of server.requests) {
      assert.equal(url, "/v1/chat/completions");
      assert.equal(body.model, "qwen");
      assert.equal(body.response_format.type, "json_schema");
      assert.equal(body.response_format.json_schema.strict, true);
      const { schema } = body.response_format.json_schema;
      assert.equal(schema.type, "array");
      assert.deepEqual(schema.items.required, ["id", "directive", "reading"]);
      assert.deepEqual(schema.items.properties.reading.required, ["norm", "action", "conditions"]);
      assert.match(body.messages[0].content, /Read the selected directive/);
      assert.match(body.messages[1].content, /Publish the draft/);
    }
  } finally {
    server.close();
  }
});

test("an invalid reply fails the reading without a rule", async () => {
  const server = await serve(['[{"id":0,"directive":true,"reading":{"norm":"maybe"}}]']);
  try {
    const report = await reviewSources(sources, {
      ...localReader({ baseUrl: server.baseUrl, model: "qwen", maxCalls: 2 }),
      consent: true,
    });
    assert.equal(report.results[0].status, "failed");
    assert.equal(report.hypothetical.diagnostics.length, 0);
    assert.equal(server.requests.length, 1);
  } finally {
    server.close();
  }
});

test("accepts only a loopback server unless remote use is allowed", () => {
  for (const host of ["localhost:11434", "127.0.0.1:8080", "127.8.9.1", "[::1]:8080"])
    assert.ok(localReader({ baseUrl: "http://" + host, model: "m", maxCalls: 1 }));
  for (const host of [
    "example.com",
    "10.0.0.5:8080",
    "192.168.1.2",
    "127.0.0.1.example.com",
    "[::2]",
  ])
    assert.throws(
      () => localReader({ baseUrl: "http://" + host, model: "m", maxCalls: 1 }),
      /not on this machine/,
    );
  assert.throws(() => localReader({ baseUrl: "file:///tmp/x", model: "m", maxCalls: 1 }), /http/);
  assert.ok(
    localReader({ baseUrl: "https://example.com", model: "m", maxCalls: 1, allowRemote: true }),
  );
});

test("the command line selects the local reader and refuses remote hosts", async () => {
  const server = await serve([JSON.stringify(rule), JSON.stringify(rule)]);
  const proxy = createServer((_, res) => res.writeHead(502).end());
  let connections = 0;
  proxy.on("connection", () => connections++);
  await new Promise<void>((done) => proxy.listen(0, "127.0.0.1", done));
  const proxyUrl = "http://127.0.0.1:" + (proxy.address() as AddressInfo).port;
  try {
    function run(...args: string[]) {
      return new Promise<{ code: number | null; data: any }>((done) => {
        const child = spawn(
          process.execPath,
          [
            "--use-env-proxy",
            "src/cli.ts",
            "review",
            "--consent",
            "--reader",
            "local",
            ...args,
            "-",
          ],
          {
            stdio: ["pipe", "pipe", "inherit"],
            env: {
              ...process.env,
              HTTP_PROXY: proxyUrl,
              http_proxy: proxyUrl,
              NO_PROXY: "",
              no_proxy: "",
            },
          },
        );
        let out = "";
        child.stdout.on("data", (chunk) => (out += chunk));
        child.on("close", (code) => done({ code, data: JSON.parse(out) }));
        child.stdin.end("Publish the draft.");
      });
    }
    const ok = await run("--base-url", server.baseUrl, "--model", "qwen");
    assert.equal(connections, 0);
    assert.equal(ok.code, 0);
    assert.equal(ok.data.results[0].status, "agreed");
    const remote = await run("--base-url", "http://example.com", "--model", "qwen");
    assert.equal(remote.data.error.code, "input.invalid");
    const bare = await run("--base-url", server.baseUrl);
    assert.equal(bare.data.error.code, "input.invalid");
    assert.equal(server.requests.length, 2);
  } finally {
    proxy.close();
    server.close();
  }
});
