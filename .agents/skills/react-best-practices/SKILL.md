---
name: react-best-practices
description: Use when writing, changing or reviewing React code in apps/sim — components, custom hooks, Zustand stores, React Query hooks and server prefetch, URL state with nuqs, list and menu ordering, and render performance. Audits a scope for useEffect, useState, useMemo/React.memo, useCallback, React Query and URL-state anti-patterns and fixes them.
argument-hint: "[scope] [topic=effects|state|memo|callbacks|react-query|url-state|all] [fix=true|false]"
---

# React Best Practices

How Sim writes React, plus an audit that finds and fixes the common anti-patterns. Read only the references the task needs.

Arguments:
- scope: what to analyze (default: your current changes). Examples: "diff to staging", "PR #123", "apps/sim/hooks/queries/", "whole codebase"
- topic: which audit to run (default: all). One of effects, state, memo, callbacks, react-query, url-state, all.
- fix: whether to apply fixes (default: true). Set to false to only propose changes.

User arguments: $ARGUMENTS

Parse `$ARGUMENTS`: pull out the `topic=` and `fix=` tokens wherever they appear and strip them; what remains is the scope.

## Which reference to read

Auditing a topic:

| topic | Read |
| --- | --- |
| effects | `references/effects.md` |
| state | `references/state.md`, and `references/hooks.md` "State shape" |
| memo | `references/memo.md` |
| callbacks | `references/callbacks.md` |
| react-query | `references/react-query.md` |
| url-state | `references/url-state.md` |
| all | all six, in the order above |

Writing or changing code, read the reference for what you touch:

- A component: `references/components.md`, and `references/performance.md` on a hot render path
- A custom hook: `references/hooks.md`
- A Zustand store, or workflow subblock values: `references/stores.md`
- A React Query hook, mutation or server prefetch: `references/react-query.md`
- Search params, tabs, filters, sort, pagination or a deep-linked entity: `references/url-state.md`
- A menu, dropdown, tab strip, command palette or any other list of items: `references/list-ordering.md`

## Audit procedure

1. Read the topic's reference and the external docs it lists under "Read before analyzing".
2. Analyze the scope for that topic's anti-patterns. Skip anything the reference lists under "Patterns that are correct".
3. If fix=true, apply the fixes. If fix=false, propose them without editing: for each change give the file path, line range, a one-line description, and the exact before/after, so a caller can apply it without re-deriving it.

For topic=all, run the topics in the table's order (effects, state, memo, callbacks, react-query, url-state). With fix=true, apply one topic's fixes before analyzing the next, since an effect or state fix often removes the memo or callback a later topic would flag. When two topics touch the same code, keep one change.

Effect and state refactors change render timing. Verify them against the running UI; never mass-apply them blind.

## References

- `references/effects.md`: useEffect anti-patterns and query-backed forms
- `references/state.md`: derived state, mirrored props, and server data copied into local state
- `references/memo.md`: useMemo and React.memo, and the two ways to avoid them
- `references/callbacks.md`: when useCallback is observed, and when it is overhead
- `references/react-query.md`: key factories, query and mutation hooks, optimistic updates, server state ownership, server prefetching
- `references/url-state.md`: what goes in the URL, nuqs wiring, Suspense, debounced search, sort, dates, deep links, the workflow-editor carve-out
- `references/components.md`: component structure, list-render performance, react-doctor false positives
- `references/hooks.md`: custom hook structure and state shape
- `references/stores.md`: Zustand store patterns and the workflow value state invariants
- `references/list-ordering.md`: list and menu order, separators, one shared order constant
- `references/performance.md`: behavior-preserving render-performance idioms, async ownership, intent prefetch
