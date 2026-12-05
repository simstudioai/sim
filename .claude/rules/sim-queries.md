---
description: React Query patterns and server prefetching for the Sim application
paths:
  - "apps/sim/hooks/queries/**/*.ts"
  - "apps/sim/**/*prefetch*.ts"
  - "apps/sim/lib/workspaces/seed-*.ts"
---

# React Query Patterns

## Hooks

- Order a query file: key factory, types, private fetchers (accepting `signal`), exported hooks. Name them `entityKeys`, `useEntity`/`useEntityList`, `useCreateEntity`, private `fetchEntity`.
- Key factories have plural intermediates (`lists()`, `details()`) so invalidation can target a prefix.
- Forward the destructured `signal` into the fetcher, not just accept it.
- `keepPreviousData` only on variable-key queries, never static keys.
- Invalidate the narrowest prefix that covers every affected view (lists, details, related views), not `entityKeys.all`.
- Plain mutations invalidate in `onSuccess`; optimistic mutations in `onSettled`, so the cache reconciles on error too. Optimistic mutations syncing with Zustand use `createOptimisticMutationHandlers` (`@/hooks/queries/utils/optimistic-mutation`).
- Never put a mutation object in `useCallback` deps: it changes on every state update. `.mutate`/`.mutateAsync` are stable.

## Server-imported primitives stay out of `'use client'`

Next.js turns every export of a `'use client'` module into a client reference on the server, so calling one from a page, layout, `prefetch.ts`, route, block, or trigger throws at runtime (`X.list is not a function`), and `next build` doesn't catch it. Key factories go in `hooks/queries/utils/<entity>-keys.ts`, standalone fetchers and mappers in `hooks/queries/utils/fetch-*.ts`; the hook module imports them back.

## Server prefetching

A prefetch fills the same cache key the client hook fills, so it must be indistinguishable from a client fetch:

1. **Read the data layer, never our own API over HTTP**: that's a round trip and a second auth for data the process can read. Where the route runs a use case, call the same use case with a principal from the route's auth policy, not a manager under it.
2. **Match the wire shape the hook caches.** A contract field declared `z.coerce.date()` means the hook holds a `Date` where route JSON holds a string; a passthrough schema (`z.custom`) means the hook caches route JSON verbatim, so seeding raw rows leaks `Date`s and server-only fields. When the route projects before responding, route and prefetch call one shared projection.
3. **Prove the viewer.** Data-layer reads carry no authorization. Resolve the viewer (`getWorkspaceHostContextForViewer`, already `cache`d by the layout) and on failure return early, caching nothing, so the client fetch reaches the route for the real 403.
4. **Always `await`.** Only settled queries are dehydrated; an unawaited prefetch is silently dropped.
5. **Don't re-seed what the layout seeded.** `getQueryClient()` is per server call, so it's a second real read, and `HydrationBoundary` defers an already-seen query to an effect that SSR never runs.

- Reuse the hook's exported `staleTime` constant and key factory: `dehydrate` carries neither, and freshness is per-observer.
- Seed with `setQueryData` only when the prefetch must be able to decline to create an entry (an empty list that must fall through to a route's creation path); `prefetchQuery` and `ensureQueryData` always create one.
- Keep prefetch imports light: they land in the route's server graph, and one barrel can drag thousands of modules.
