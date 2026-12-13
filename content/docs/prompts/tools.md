---
title: Catching MCP schema drift
description: Walk through a minimal MCP capture and Markdown guide to catch renamed fields, missing inputs, and mismatched defaults.
navigation:
  title: MCP schema drift
  order: 11
  group: Examples
---

When an MCP server renames a parameter or changes a default, `.agents/mcp.md` can quietly fall out of sync with the live `tools/list` schema. Passing both files to `scan` or the base CLI catches that drift offline.

## Minimal synthetic files

Save a `tools/list` capture in `tools.json` with a server name, two top-level inputs (`id` and `limit`), and a numeric schema default (`20`) that disagrees with the field description (`10`).

```json
{
  "initialize": { "serverInfo": { "name": "Library" } },
  "tools": [
    {
      "name": "read",
      "description": "Read one item.",
      "inputSchema": {
        "type": "object",
        "properties": {
          "id": { "type": "string", "description": "Item identifier." },
          "limit": { "type": "number", "default": 20, "description": "Max rows (defaults to 10)." }
        }
      }
    }
  ]
}
```

Now write `.agents/mcp.md` with the matching server heading (`# Library`), but using an outdated field name (`itemId`) and omitting `limit`.

```md
# Library

## read

Read one item.

### Inputs

- `itemId` Item identifier.
```

## Run the check

Run the base CLI against both files.

```sh
node dist/cli.js .agents/mcp.md tools.json
```

The command exits with status `1`, prints `{"entries":5,"partial":0,"diagnostics":4}` to stdout, and writes four diagnostics with file, line, and column to stderr without printing prompt text.

| Code                  | Severity  | Cause                                                               |
| --------------------- | --------- | ------------------------------------------------------------------- |
| `mcp.defaultMismatch` | `warning` | `limit` description says `10` while schema `default` is `20`        |
| `mcp.unknownInput`    | `error`   | `.agents/mcp.md` lists `itemId`, which is absent from `inputSchema` |
| `mcp.missingInput`    | `error`   | Top-level input `id` is not documented under `### Inputs`           |
| `mcp.missingInput`    | `error`   | Top-level input `limit` is not documented under `### Inputs`        |

## Reproduce and verify in TypeScript

You can run the same check in memory with `scan` and confirm that updating the Markdown removes every contract error.

```ts
import { scan } from "@words-with-agents/prompts";

const capture = JSON.stringify({
  initialize: { serverInfo: { name: "Library" } },
  tools: [
    {
      name: "read",
      description: "Read one item.",
      inputSchema: {
        type: "object",
        properties: {
          id: { type: "string", description: "Item identifier." },
          limit: { type: "number", default: 20, description: "Max rows (defaults to 10)." },
        },
      },
    },
  ],
});

const broken = scan([
  {
    path: ".agents/mcp.md",
    text: "# Library\n## read\nRead one item.\n### Inputs\n- `itemId` Item identifier.\n",
  },
  { path: "tools.json", text: capture },
]);

const fixed = scan([
  {
    path: ".agents/mcp.md",
    text: "# Library\n## read\nRead one item.\n### Inputs\n- `id` Item identifier.\n- `limit` Max rows.\n",
  },
  { path: "tools.json", text: capture },
]);

console.log(broken.diagnostics.map((d) => [d.code, d.severity]));
// [
//   ["mcp.defaultMismatch", "warning"],
//   ["mcp.unknownInput", "error"],
//   ["mcp.missingInput", "error"],
//   ["mcp.missingInput", "error"],
// ]
console.log(fixed.diagnostics.map((d) => [d.code, d.severity]));
// [["mcp.defaultMismatch", "warning"]]
```

Only the schema description warning remains until `tools.json` aligns its description with `default`. See [CLI](/docs/prompts/cli) for stream behavior and [Catalog](/docs/prompts/catalog) for loading checked tool copy through Vite.
