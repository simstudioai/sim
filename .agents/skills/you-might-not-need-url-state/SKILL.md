---
name: you-might-not-need-url-state
description: Analyze and fix URL/query-param state anti-patterns — manual useSearchParams reads, hand-built query mutations, view-state trapped in useState, and objects in the URL
argument-hint: "[scope] [fix=true|false]"
---

# You Might Not Need URL State

Arguments:
- scope: what to analyze (default: your current changes). Examples: "diff to staging", "PR #123", "app/workspace/[workspaceId]/tables/", "whole codebase"
- fix: whether to apply fixes (default: true). Set to false to only propose changes.

User arguments: $ARGUMENTS

`.claude/rules/sim-url-state.md` is the source of truth: read it first, then review the scope against it. Most often missed:

- `useSearchParams().get(...)` or `new URLSearchParams(window.location.search)` reading view-state → `useQueryState(s)` bound to a co-located `search-params.ts`. Read-once auth/invite/redirect signals stay on `useSearchParams`.
- `window.history.replaceState` / `pushState` mutating a param → a nuqs setter.
- `import { z }` validating params in client code → nuqs parsers.

For each finding, pick the home from the rule's decision table; never force ephemeral, high-frequency, or socket-synced state into the URL. If fix=true, apply the fixes and delete the replaced state and sync effects; if fix=false, propose them without applying.
