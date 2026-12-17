---
title: Check MCP documentation
description: Compare `.agents/mcp.md` against a saved MCP `tools/list` capture offline to repair input drift and schema default mismatches.
navigation:
  title: Check MCP docs
  order: 3
  group: Guides
---

Compare `.agents/mcp.md` against a **saved MCP capture** (a recorded JSON `tools/list` response) with `scan` or the base CLI. This offline check inspects names and captured defaults without calling a live server or tool handler. Requires `aunque` on Node.js 24+ ([quick start](/docs)).

## Create matching files

Match `initialize.serverInfo.name` with a `# ` heading and each **tool** with a `## ` heading. Under `### Inputs`, list each **top-level input** (a direct property of `inputSchema.properties`) with a dash, backticked name, and description.

```json [tools.json]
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

```md [.agents/mcp.md]
# Library

## read

Read one item.

### Inputs

- `itemId` Item identifier.
```

## Run the check

```sh
npx aunque .agents/mcp.md tools.json
```

The command exits `1` with counts on stdout and four diagnostics on stderr.

```json [Output]
{"entries":5,"partial":0,"diagnostics":4}
```

```text [Stderr]
[mcp.defaultMismatch] The documented default differs from the input schema. Check which value applies.
╰▶ sources: tools.json:11:93
[mcp.unknownInput] No matching input in the schema.
╰▶ sources: .agents/mcp.md:9:4
[mcp.missingInput] Document this input in the tool section.
╰▶ sources: tools.json:10:17
[mcp.missingInput] Document this input in the tool section.
╰▶ sources: tools.json:11:20
```

| Code | Severity | Cause |
| --- | --- | --- |
| `mcp.defaultMismatch` | `warning` | `limit` description claims `10` where schema sets `20` |
| `mcp.unknownInput` | `error` | Obsolete `itemId` is absent from `inputSchema` |
| `mcp.missingInput` | `error` | Undocumented input `id` under `### Inputs` |
| `mcp.missingInput` | `error` | Undocumented input `limit` under `### Inputs` |

The default check compares numeric or boolean schema defaults against descriptions inside the capture only. It skips default claims in `.agents/mcp.md`.

## Repair both files

Replace `itemId` with `id` and document `limit` in `.agents/mcp.md`, then rerun.

```md [.agents/mcp.md]
# Library

## read

Read one item.

### Inputs

- `id` Item identifier.
- `limit` Max rows.
```

```sh
npx aunque .agents/mcp.md tools.json
```

```json [Output]
{"entries":6,"partial":0,"diagnostics":1}
```

```text [Stderr]
[mcp.defaultMismatch] The documented default differs from the input schema. Check which value applies.
╰▶ sources: tools.json:11:93
```

The contract errors clear and the exit code drops to `0`, leaving only the default warning. Align the `limit` description in `tools.json` with `(defaults to 20)` and rerun to clear it with empty stderr and exit `0`.

```json [tools.json]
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
          "limit": { "type": "number", "default": 20, "description": "Max rows (defaults to 20)." }
        }
      }
    }
  ]
}
```

```sh
npx aunque .agents/mcp.md tools.json
```

```json [Output]
{"entries":6,"partial":0,"diagnostics":0}
```

## Next

- [Commands and exit codes](/docs/cli), check base scan streams and exit codes
- [MCP scanner reference](https://github.com/words-with-agents/evenif/blob/main/docs/reference.md#write-one-file-for-a-server), read remaining MCP rules
- [Vite server loading](https://github.com/words-with-agents/evenif/blob/main/docs/reference.md#load-prompts-and-tool-descriptions-on-the-server-with-vite), serve checked tool docs on the server
