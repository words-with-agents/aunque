# Aunque

Aunque is the npm package and CLI executable `aunque` (`evenif` repository) for Node.js 24 or later. Its built-in static checks run locally without executing your application or calling a model.

Install it in a writable Node project with a `package.json`.

```sh
npm init -y # only in a new empty folder
pnpm add -D aunque
```

Pipe two conflicting instructions to `doctor`.

```sh
printf '%s\n' \
  'If approved, deploy the release.' \
  'If tests fail, never deploy the release.' \
  | npx aunque doctor -
```

```json [Output]
{"files":1,"entries":1,"fidelity":{"pending":2},"logic":{"groups":1,"pairs":1,"crossFilePairs":0,"scenarios":4,"conflicts":1,"uncertain":0,"cycles":0,"skipped":0,"lean":"notRun"},"coverage":{"directive":2,"fact":0,"excluded":0,"unresolved":0,"holes":0},"diagnostics":[{"code":"logic.conflict","severity":"warning","message":"Check two incompatible instructions under the same conditions.","source":{"file":1,"line":1,"column":1},"related":{"file":1,"line":2,"column":1},"witness":{"group":0,"scenario":3,"values":[true,true]},"suggestion":"Specify when each instruction applies or identify the higher authority."}]}
```

`doctor` writes JSON to stdout with empty stderr. This `logic.conflict` warning alone exits `0`. Both lines compile (`coverage.directive` `2`, `coverage.unresolved` `0`), and `logic.conflict` links line `1` (`source`) to line `2` (`related`) when both conditions hold (`witness.values` `[true, true]`).

Save those lines in `path/to/AGENTS.md` to check a file by path, or run `npx aunque --help` for other commands.

```md [path/to/AGENTS.md]
If approved, deploy the release.
If tests fail, never deploy the release.
```

```sh
npx aunque doctor path/to/AGENTS.md
```

## Limits

- Static checks inspect written rules only. Test runtime agent behavior separately.
- Lines in `coverage.unresolved` skip logic checks. Human review decides intent and checks them.

## Checkout setup

From the repository root, install checkout dependencies with pinned `pnpm@12.28.0` and compile TypeScript into `dist/`.

```sh
pnpm install --frozen-lockfile
pnpm build
```

Without a consumer install, `npx aunque` does not run the checkout build. Run `node dist/cli.js` in place of `npx aunque`.

## Docs

- [Quick start](content/docs/index.md), fix this conflict and read the guides
- [Full reference](docs/reference.md), CLI, API, MCP checks, and optional Lean proofs
- [Compare guides from the same project](docs/reference.md#compare-guides-from-the-same-project), check sibling guides
- [Check the reading and the proof separately](docs/reference.md#check-the-reading-and-the-proof-separately), independently review compiled rule readings with `reviewPrompt`
- [Trace inherited conditions](docs/reference.md#trace-inherited-conditions) with `doctor --context`
- [Use a reviewed heading or list introduction](docs/reference.md#use-a-reviewed-heading-or-list-introduction), preserve inherited conditions for a prerequisite proposal
