# EvenIf

Prompts in `AGENTS.md`, skills, and tool docs grow until rules collide. One section requires an action while another forbids it, or two steps demand impossible ordering. EvenIf checks those files locally with no LLM call.

## Install

EvenIf is on npm as `aunque` (Spanish for "even if"). It needs Node 24 or later.

```sh
npx aunque doctor AGENTS.md
```

## Local setup

To work on it, install and build from the repo root with pnpm.

```sh
pnpm install --frozen-lockfile
pnpm build
```

## Example

```sh
printf '%s\n' \
  'If approved, deploy the release.' \
  'If tests fail, never deploy the release.' \
  | node dist/cli.js doctor -
```

`doctor` prints JSON with `coverage.directive` at `2`, `coverage.unresolved` at `0`, and a `logic.conflict` warning linking line 1 (`source`) to line 2 (`related`). `witness.values` (`[true, true]`) shows the case where both conditions hold.

Change line 1 to `If approved, deploy the release unless tests fail.` and run it again. `diagnostics` returns `[]`.

To check your own file, run:

```sh
node dist/cli.js doctor path/to/AGENTS.md
```

Run `node dist/cli.js --help` for the other commands.

See [project guide checks](docs/reference.md#compare-guides-from-the-same-project) to compare adjacent guides, or [reading and proof checks](docs/reference.md#check-the-reading-and-the-proof-separately) to verify compiled rules with Lean and independently review their interpretation.

## Limits

EvenIf parses a controlled subset of English and Spanish directives. Unrecognized lines stay in `coverage.unresolved` outside logic checks, so inspect `coverage` alongside `diagnostics`.

Each entry uses its own scope by default, and `logic.conflict` exits `0` as a warning. Static checks inspect written rules. Test runtime agent behavior separately.

## Docs

- [Full English reference](docs/reference.md) for the complete CLI, TypeScript API, MCP checks, and optional Lean proofs
- [Trace inherited conditions](docs/reference.md#trace-inherited-conditions) with `doctor --context`
- [Use a reviewed heading or list introduction](docs/reference.md#use-a-reviewed-heading-or-list-introduction) to preserve case restrictions when reviewing a prerequisite
- [Documentation site guides](content/docs/index.md) for step-by-step walkthroughs
