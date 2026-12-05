---
name: cleanup
description: Run all code quality passes — effects and state, memo and callbacks, React Query, emcn design review, url-state, comments, and test-audit — analyzing in parallel, then applying fixes sequentially
argument-hint: "[scope] [fix=true|false]"
---

# Cleanup

Arguments:
- scope: what to review (default: your current changes). Examples: "diff to staging", "PR #123", "src/components/", "whole codebase"
- fix: whether to apply fixes (default: true). Set to false to only propose changes.

User arguments: $ARGUMENTS

## Step 1 — Parallel analysis (read-only)

Parse `$ARGUMENTS` into `scope` and `fix`: extract the `fix=true|false` token wherever it appears and strip it from `scope`. `fix` is consumed by Step 3 only; every pass below is analysis-only.

Spawn the passes concurrently as subagents in a **single message**. Each analyzes the parsed `scope`, makes no edits, and returns a structured list: file path, line range, one-line description, and exact before/after for every proposed change.

1. **Effects and state**: review `useEffect` and `useState` against `.claude/rules/sim-hooks.md` (prop mirroring, adjust-during-render, mutation flags, query-backed forms) and https://react.dev/learn/you-might-not-need-an-effect. These refactors change render timing.
2. **Memo and callback**: review `useMemo`, `React.memo`, and `useCallback` against `.claude/rules/sim-react-performance.md` and `.claude/rules/sim-components.md`.
3. `/react-query-best-practices <scope> fix=false`
4. `/you-might-not-need-url-state <scope> fix=false`
5. `/emcn-design-review <scope> fix=false`
6. `/you-might-not-need-a-comment <scope> fix=false`
7. `/test-audit audit <test paths>`, only when the scope adds or changes test files (`*.test.ts(x)`, `*.integration.ts`, `**/e2e/**`, `apps/sim/scripts/test-*-e2e.ts`). Resolve the scope to concrete paths first (`git diff --name-only` against its base). It applies the authoring gate to every new or changed test and proposes deleting the ones that fail it.

## Step 2 — Converge

Merge findings, keep each tagged by pass, drop ones a sibling made moot. Where two passes touch the same region, reconcile into one change carrying the label of whichever pass comes first in the Step 3 order.

## Step 3 — Sequential apply

If `fix=false`, report the Step 2 proposals and stop.

Otherwise apply in the main context, pass by pass: effects/state → memo/callback → React Query → url-state → emcn → comments → tests. Structural passes settle before comments, so the comment pass never edits lines another pass rewrites; tests go last and win over any other pass's proposal on a test file they delete.

Every proposal was computed against the original files, so locate each edit by content, not line number, and re-derive or drop it if an earlier pass changed the region. Never force a stale snippet.

## Step 4 — Summary

Per pass: what it found, what was applied vs. skipped as redundant, and what needs a human decision.
