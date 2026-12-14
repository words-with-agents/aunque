---
title: EvenIf
seo.title: EvenIf for TypeScript
description: A TypeScript library for finding, composing, and checking the instructions an agent receives.
navigation.title: Introduction
navigation.order: 1
---

`@words-with-agents/prompts` reads instructions from Markdown, source code, workflow YAML, and saved MCP tool descriptions. It can trace a prompt back to the file that defines it, check whether two rules can apply together, and show what changes when you edit them.

[Try the interactive demo](/#demo) to see a conflict, an order cycle, and a duplicate rule in the same prompt editor.

The package is private and requires Node.js 24 or later. The [TypeScript API](/docs/catalog) accepts files as `{ path, text }` objects. The [CLI](/docs/cli) reads paths or standard input. Both can run the static checks locally without starting your application or calling a model.

## What the library returns

| Question                               | Function                          | Result                                                      |
| -------------------------------------- | --------------------------------- | ----------------------------------------------------------- |
| Where does this instruction come from? | [`scan`](/docs/sources)           | Text, source locations, and placeholders for unknown values |
| What inputs does this prompt need?     | [`compilePrompts`](/docs/catalog) | Expanded Markdown templates and TypeScript input types      |
| Can these instructions run together?   | [`doctor`](/docs/analysis)        | Coverage counts and diagnostics with locations              |
| What applies in a particular case?     | [`evaluate`](/docs/rules)         | The rules that apply, those overridden, and any conflicts   |
| Did a rewrite change the policy?       | [`diffPolicies`](/docs/analysis)  | The scenarios that gained or lost an outcome                |

## What a check can tell you

“After approval, you **may** publish” and “After approval, you **must** publish” can each be consistent. Only the first lets the agent choose. [Preserving permissions](/docs/permissions) shows how a comparison catches that change even when both versions pass a consistency check.

A report with no conflicts tells you about the rules the compiler recognized. [Coverage](/docs/coverage) shows what it left unread. [Sequences](/docs/sequences) explains when the order or number of actions matters.

For checks against a tool schema, see [Catching MCP schema drift](/docs/tools). For batch checks on files, conversations, and revisions, see [Audits](/docs/audit).
