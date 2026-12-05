---
name: you-might-not-need-a-comment
description: Analyze and fix redundant or self-explanatory inline comments — remove noise, promote genuine documentation to TSDoc
argument-hint: "[scope] [fix=true|false]"
---

# You Might Not Need a Comment

Arguments:
- scope: what to analyze (default: your current changes). Examples: "diff to staging", "PR #123", "src/components/", "whole codebase"
- fix: whether to apply fixes (default: true). Set to false to only propose changes.

User arguments: $ARGUMENTS

Apply the comment rule in root `CLAUDE.md` → "Working here" to the scope: delete comments that restate the code, its names, or its signature, and history that belongs in the commit message. Also:

- Convert genuine documentation written as stacked `//` lines on a declaration into a `/** ... */` TSDoc block.
- Never touch a `<kebab-tag>: <reason>` annotation that a script under `scripts/` greps for (`// boundary-raw-fetch:`, `// double-cast-allowed:`, `-- migration-safe:`, `/** svg-path-precision-exception: ... */`, …), or tooling directives (`// biome-ignore`, `// @ts-expect-error`, `/** @vitest-environment jsdom */`).
- Keep `// TODO` / `// FIXME` that point at real, still-open work.
- Prefer deletion over rewriting and never add comments in this pass. When unsure whether a comment encodes a real *why*, keep it.

If fix=true, apply the fixes; if fix=false, propose them without applying.
