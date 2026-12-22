import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, symlink, writeFile } from "node:fs/promises";
import { IncomingMessage, ServerResponse } from "node:http";
import { Socket } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { promptPlugin } from "../src/vite.ts";

const id = "virtual:agent-prompts";
const file = ".agents/prompts.md",
  fragment = ".agents/prompts/shared.md";
const marker = "private_marker";

async function setup(t: TestContext) {
  const root = await mkdtemp(join(tmpdir(), "prompt-plugin-"));
  t.after(() => rm(root, { force: true, recursive: true }));
  await mkdir(join(root, ".agents/prompts"), { recursive: true });
  const put = (path: string, text: string) => writeFile(join(root, path), text);
  await put(file, "## main\n@./prompts/shared.md#intro");
  await put(fragment, "## intro\nRead " + marker + ".");
  return { root, put };
}

function fixture(root: string, files = [file, fragment]) {
  const plugin = promptPlugin({ files });
  plugin.configResolved({ root, base: "/" });
  const watched = new Set<string>();
  const load = (consumer = "server", path = "\0" + id) =>
    plugin.load.call(
      { environment: { config: { consumer } }, addWatchFile: (file) => watched.add(file) },
      path,
    );
  return { plugin, load, watched };
}

test("serves only the fixed server module and watches every supplied section", async (t) => {
  const { root, put } = await setup(t);
  const { plugin, load, watched } = fixture(root);
  assert.equal(plugin.resolveId(id), "\0" + id);
  assert.equal(plugin.resolveId(id + "/other"), undefined);
  assert.equal(await load("server", "\0" + id + "?raw"), undefined);
  await assert.rejects(load("client"), /server/);
  assert.equal(watched.size, 0);
  assert.match((await load())!, /private_marker/);
  assert.deepEqual(watched, new Set([join(root, file), join(root, fragment)]));
  await put(fragment, "## intro\nUpdated.");
  assert.match((await load())!, /Updated/);
});

test("uses explicit dependencies and refuses missing includes and links", async (t) => {
  const { root, put } = await setup(t);
  for (const files of [
    [],
    [file, file],
    ["/etc/config.json"],
    [".agents/../config.json"],
    [".agents/config.ts"],
    [".agents/prompts/../../a.md"],
  ])
    assert.throws(() => promptPlugin({ files }), /List distinct/);
  await assert.rejects(fixture(root, [file]).load(), /prompt.missing/);
  await put("other.json", "{}");
  await symlink(join(root, "other.json"), join(root, ".agents/tools.json"));
  await assert.rejects(fixture(root, [".agents/tools.json"]).load(), /regular prompt files/);
});

test("emits Markdown tool descriptions, checks drift and omits the captured copy", async (t) => {
  const { root, put } = await setup(t);
  const doc = ".agents/mcp.md",
    capture = ".agents/tools.json";
  const docs = "# Catalog\n## read/x\nRead a record.\n### Inputs\n- `name` Name the record.";
  await put(doc, docs);
  await put(
    capture,
    JSON.stringify({
      tools: [
        {
          name: "read/x",
          description: marker,
          inputSchema: { type: "object", properties: { name: { type: "string" } } },
        },
      ],
    }),
  );
  const { load } = fixture(root, [doc, capture]);
  const code = (await load())!;
  assert.doesNotMatch(code, /private_marker/);
  const value = await import("data:text/javascript," + encodeURIComponent(code));
  assert.deepEqual(value.mcp["read/x"], {
    description: "Read a record.",
    inputs: { name: "Name the record." },
  });
  await put(doc, docs.replace("`name`", "`other`"));
  await assert.rejects(load(), /mcp.unknownInput/);
});

test("surfaces anonymous Doctor findings and serves no raw inputs to clients", async (t) => {
  const { root, put } = await setup(t);
  await put(file, "## one\nRead the report. Never read the report.");
  const { plugin, load } = fixture(root);
  assert.match((await load())!, /logic.conflict/);
  await assert.rejects(load("client", join(root, file) + "?raw"), /server/);
  assert.equal(await load("client", join(root, "other", file)), undefined);
  plugin.configResolved({ root, base: "/app/" });
  plugin.configureServer({
    middlewares: {
      use(handle) {
        for (const [url, expected] of [
          ["/app/.agents/prompts.md?raw", 404],
          ["/.agents/prompts.md", 404],
          ["/app/@fs" + join(root, file), 404],
          ["/@fs" + join(root, file), 404],
          ["/app/@fs/" + join(root, file), 404],
          ["/app/@fs" + join(root, ".agents/other.md"), 200],
          ["/app/other/.agents/prompts.md", 200],
          ["/.agents/other.md", 200],
          ["/%E0", 400],
        ] as const) {
          const req = new IncomingMessage(new Socket());
          req.url = url;
          const res = new ServerResponse(req);
          let passed = false;
          handle(req, res, () => {
            passed = true;
          });
          assert.equal(res.statusCode, expected);
          assert.equal(passed, expected === 200);
          req.destroy();
        }
      },
    },
  });
  plugin.configResolved({ root: "C:\\repo", base: "/app/" });
  plugin.configureServer({
    middlewares: {
      use(handle) {
        for (const [url, expected] of [
          ["/app/@fs/C:/repo/.agents/prompts.md", 404],
          ["/@fs/C:/repo/.agents/prompts.md", 404],
          ["/app/@fs/C:/repo/.agents/other.md", 200],
        ] as const) {
          const req = new IncomingMessage(new Socket());
          req.url = url;
          const res = new ServerResponse(req);
          let passed = false;
          handle(req, res, () => {
            passed = true;
          });
          assert.equal(res.statusCode, expected);
          assert.equal(passed, expected === 200);
          req.destroy();
        }
      },
    },
  });
});

test("matches Vite's encoded base before checking private inputs", async (t) => {
  const { root } = await setup(t);
  const { plugin } = fixture(root);
  const base = "/caf%C3%A9/";
  plugin.configResolved({ root, base });
  plugin.configureServer({
    middlewares: {
      use(handle) {
        for (const [path, expected] of [
          [file, 404],
          [".agents/other.md", 200],
        ] as const) {
          const req = new IncomingMessage(new Socket());
          req.url = base + path;
          const res = new ServerResponse(req);
          let passed = false;
          handle(req, res, () => {
            passed = true;
          });
          assert.equal(res.statusCode, expected);
          assert.equal(passed, expected === 200);
          req.destroy();
        }
      },
    },
  });
});

test("listed input changes invalidate the server graph even after a failed load", async (t) => {
  const { root, put } = await setup(t);
  const { plugin, load } = fixture(root);
  const invalidated: string[] = [];
  const environment = (consumer: string) => ({
    config: { consumer },
    moduleGraph: { onFileChange: (path: string) => invalidated.push(path) },
  });
  await put(fragment, "## other\nRead the draft.");
  await assert.rejects(load(), /prompt.missing/);
  await put(fragment, "## intro\nRead the draft.");
  assert.equal(plugin.perEnvironmentWatchChangeDuringDev, true);
  plugin.watchChange.call({ environment: environment("server") }, join(root, fragment));
  assert.match((await load())!, /Read the draft/);
  await put(fragment, "## intro\nRead the report.");
  plugin.watchChange.call({ environment: environment("server") }, join(root, fragment));
  assert.match((await load())!, /Read the report/);
  plugin.watchChange.call({ environment: environment("client") }, join(root, fragment));
  plugin.watchChange.call({ environment: environment("server") }, join(root, "other.md"));
  assert.deepEqual(invalidated, ["\0" + id, "\0" + id]);
});
