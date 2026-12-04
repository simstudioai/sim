---
name: react-query-best-practices
description: Audit React Query usage for best practices — key factories, staleTime, mutations, and server state ownership
argument-hint: "[scope] [fix=true|false]"
---

# React Query Best Practices

Arguments:
- scope: what to analyze (default: your current changes). Examples: "diff to staging", "PR #123", "src/hooks/queries/", "whole codebase"
- fix: whether to apply fixes (default: true). Set to false to only propose changes.

User arguments: $ARGUMENTS

Review the scope against `.claude/rules/sim-queries.md` (keys, hooks, mutations, optimistic updates, server prefetching) and these judgment calls no check catches:

- Warm data on hover/focus with `prefetchQueryOnIntent` (`hooks/queries/utils/prefetch-query-on-intent.ts`); never temporarily enable a mounted hidden observer, which can stay active after focus restoration and refetch data for closed UI.
- When gating a query by view or modal state, move every consumer to the active query too: imperative refresh and pagination, loading and error feedback, and data-derived controls must never read a disabled query or a previous key's placeholder data.
- Compose caller `enabled` with required-param guards (`Boolean(id) && (options?.enabled ?? true)`); spreading options after the guard lets `{ enabled: true }` re-enable an invalid request.
- A disabled query can still report `isPending: true`. Aggregate loading only over enabled queries, or an optional query holds the whole surface in a permanent loading state.
- Authorization and policy queries fail closed: pending or errored data must not get the same fallback as a loaded unrestricted policy; disable guarded actions until the query succeeds.

If fix=true, apply the fixes; if fix=false, propose them without applying.
