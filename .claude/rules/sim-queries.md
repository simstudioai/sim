---
description: React Query patterns for the Sim application
paths:
  - "apps/sim/hooks/queries/**/*.ts"
  - "apps/sim/ee/*/hooks/**/*.ts"
---

# React Query Patterns

React Query hooks live in `hooks/queries/`, or in an enterprise feature's `ee/<feature>/hooks/`; a component or another hook calls them and never imports a query or mutation hook (`useQuery`, `useMutation`, and their `Queries`/`Infinite`/`Suspense` forms) itself (`check:react-query` `query-hook-location`; `useQueryClient` is fine anywhere). Shareable client view-state goes in the URL instead (`.claude/rules/sim-url-state.md`). Hooks import named type aliases from `@/lib/api/contracts/**` and call `requestJson`; the raw-`fetch` exceptions are in `.claude/rules/sim-api-contracts.md`.

## Query Key Factory

Every query file defines a hierarchical keys factory with an `all` root key and intermediate plural keys for prefix-level invalidation:

```typescript
export const entityKeys = {
  all: ['entity'] as const,
  lists: () => [...entityKeys.all, 'list'] as const,
  list: (workspaceId?: string) => [...entityKeys.lists(), workspaceId ?? ''] as const,
  details: () => [...entityKeys.all, 'detail'] as const,
  detail: (id?: string) => [...entityKeys.details(), id ?? ''] as const,
}
```

Never use inline query keys — always use the factory.

**Every identifier the `queryFn` forwards into the fetch appears in the `queryKey`** (`workspaceId`, `cursor`, `limit`, an org id; not `signal` or `pageParam`), or distinct fetches share one cache entry, across tenants included. The lone exception is a globally-unique id as the key while a second fetch arg is only an authz scope that cannot collide: annotate it `// rq-lint-allow: <reason>`.

## Server-importable query primitives must NOT live in a `'use client'` module

Next.js turns **every** export of a `'use client'` module into a client reference in the server bundle. Server-evaluated code (RSC `page.tsx`/`layout.tsx`, `prefetch.ts`, route handlers, **block definitions**, triggers/workers) can render such an export but **calling** one throws at runtime (`Attempted to call X from the server but X is on the client`, or `X.list is not a function` for an object). `next build` does **not** catch it.

So any **query-key factory, standalone `requestJson` fetcher, mapper, or constant** that a server module imports must live in a **non-`'use client'`** module:

- key factories → `hooks/queries/utils/<entity>-keys.ts` (see `folder-keys.ts`, `table-keys.ts`, `credential-keys.ts`)
- standalone fetchers/mappers → `hooks/queries/utils/fetch-*.ts` / `*-list-query.ts` (see `fetch-workflow-envelope.ts`, `fetch-workspace-credentials.ts`)

The `'use client'` hook module imports these back. `bun run check:client-boundary` checks prefetch, route, trigger and block files; for a genuinely browser-only path, put `// client-boundary-allow: <reason>` on the line above the import.

## File Structure

```typescript
// 1. Query keys factory
// 2. Types (if needed)
// 3. Private fetch functions (accept signal parameter)
// 4. Exported hooks
```

## Query Hook

- Every `queryFn` destructures and forwards `signal`.
- Every query has an explicit `staleTime` from a named exported constant (`ENTITY_LIST_STALE_TIME`), never an inline number; a `prefetch.ts` seeding the same key reuses that constant.
- `keepPreviousData` only on variable-key queries, never on static keys.

```typescript
import { requestJson } from '@/lib/api/client/request'
import { listEntitiesContract, type EntityList } from '@/lib/api/contracts/<domain>'

export const ENTITY_LIST_STALE_TIME = 60 * 1000

async function fetchEntities(workspaceId: string, signal?: AbortSignal): Promise<EntityList> {
  const data = await requestJson(listEntitiesContract, {
    query: { workspaceId },
    signal,
  })
  return data.entities
}

export function useEntityList(workspaceId?: string, options?: { enabled?: boolean }) {
  return useQuery({
    queryKey: entityKeys.list(workspaceId),
    queryFn: ({ signal }) => fetchEntities(workspaceId as string, signal),
    enabled: Boolean(workspaceId) && (options?.enabled ?? true),
    staleTime: ENTITY_LIST_STALE_TIME,
    placeholderData: keepPreviousData, // OK: workspaceId varies
  })
}
```

## Polling and Eager Refetches

- A `refetchInterval` that polls only while the data reports work in flight needs a terminal bound, or work the server left in a non-terminal state costs a request every few seconds for as long as the tab is open. Prefer a stalled flag the server computes (the knowledge document list's `processingStalled`), since the windows usually depend on server configuration. Otherwise compare the work's server timestamp with `Date.now()` in the same condition, or annotate `// rq-lint-allow: <what settles it>` naming the server reaper or TTL. Never cap with `dataUpdateCount`: it never resets, so a page left open stops polling new work.
- `refetchOnMount: 'always'` and `refetchOnWindowFocus: 'always'` bypass `staleTime` for every reader, so every mount or focus sends a request. Give them only to the surface that needs them, with `// rq-lint-allow: <reason>`. `refetchOnWindowFocus: true` needs no annotation: it refetches only a stale query.

## Mutation Hook

- Invalidate targeted prefixes (`entityKeys.lists()`), not `entityKeys.all`, and cover every affected prefix (lists, details, related views).
- Plain mutations invalidate in `onSuccess`; optimistic ones in `onSettled`, so the cache reconciles on error too.

```typescript
export function useCreateEntity() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (body: CreateEntityBody) => requestJson(createEntityContract, { body }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: entityKeys.lists() })
    },
  })
}
```

## Optimistic Updates

```typescript
export function useUpdateEntity() {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: async (variables) => { /* ... */ },
    onMutate: async (variables) => {
      await queryClient.cancelQueries({ queryKey: entityKeys.detail(variables.id) })
      const previous = queryClient.getQueryData(entityKeys.detail(variables.id))
      queryClient.setQueryData(entityKeys.detail(variables.id), /* optimistic value */)
      return { previous }
    },
    onError: (_err, variables, context) => {
      queryClient.setQueryData(entityKeys.detail(variables.id), context?.previous)
    },
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: entityKeys.lists() })
      queryClient.invalidateQueries({ queryKey: entityKeys.detail(variables.id) })
    },
  })
}
```

For optimistic mutations syncing with Zustand, use `createOptimisticMutationHandlers` from `@/hooks/queries/utils/optimistic-mutation`.

## useCallback Dependencies

Never put a mutation object (`createEntity`) in a `useCallback` dependency array: it changes on every state update, while `.mutate()` / `.mutateAsync()` are stable.

```typescript
// ✗ Bad — causes unnecessary recreations
const handler = useCallback(() => {
  createEntity.mutate(data)
}, [createEntity]) // unstable reference

// ✓ Good — omit from deps, mutate is stable
const handler = useCallback(() => {
  createEntity.mutate(data)
}, [data])
```

## Server prefetching

A server prefetch fills the *same* cache key a client hook fills, so it must be indistinguishable from a client fetch. Five rules:

1. **Read the data layer, never our own API over HTTP.** A server-to-server call to `/api/...` costs a round trip and a second authentication for data the process can already read. Where the route runs an application use case, call that same use case with a principal from the same auth policy the route declares — not a manager underneath it.
2. **Match the wire shape the hook caches.** The hook's data is whatever `requestJson(contract, …)` produced, so the seed must equal it. Two traps: a contract field declared `z.coerce.date()` means the hook holds a `Date` where raw route JSON holds a string; a passthrough response schema (`z.custom`) means the hook caches route JSON *verbatim*, so seeding raw rows leaks `Date`s and server-only fields. When the route projects before responding, share that projection — have the route and the prefetch call one function.
3. **Prove the viewer.** Data-layer reads carry no authorization; the route used to provide it. Resolve the viewer (`getWorkspaceHostContextForViewer`, already `cache`d by the layout so it costs nothing) and return early on failure, caching nothing — the client fetch then reaches the route for the real 403. Never widen what a viewer can see.
4. **Always `await`.** Only a settled query is dehydrated, so an unawaited prefetch is silently dropped from the payload and the pane waterfalls anyway.
5. **Don't repeat what the layout already seeded.** `getQueryClient()` builds a new client per server call, so a page re-seeding a layout key is a genuine second read — and `HydrationBoundary` defers an already-seen query to an effect, which SSR never runs, so it never reaches the server render either.

Reuse the hook's exported `staleTime` constant and its key factory; `dehydrate` carries neither options nor `staleTime`, and freshness is per-observer.

Seed with `setQueryData` only when the prefetch must be able to *decline* to create an entry (an empty list that has to fall through to a route's creation path). `prefetchQuery` and `ensureQueryData` always create one.

Keep prefetch imports light. A page prefetch's imports land in that route's server graph, so pulling a barrel to reach one function can drag thousands of modules behind it — `bun run check:tool-registry-boundary` gates this per page.

## Naming

- **Keys**: `entityKeys`
- **Query hooks**: `useEntity`, `useEntityList`
- **Mutation hooks**: `useCreateEntity`, `useUpdateEntity`, `useDeleteEntity`
- **Fetch functions**: `fetchEntity`, `fetchEntities` (private)

## Enforcement

`bun run check:react-query` enforces the key factory (with its `all` root), `staleTime`, `signal`, key/fetch-arg agreement (`key-fetch-arg-drift`), a terminal bound on an inline status-keyed `refetchInterval` (`unbounded-status-poll`; a named poll function is not inspected), a reason on `'always'` refetches (`eager-refetch`), one request per org rather than per workspace (`workspace-query-fanout`, see `sim-react-performance.md`), query hooks only in the query layer (`query-hook-location`), and no `isLoadingError` reads (`loading-error-flag`, see `sim-settings-pages.md`). For a genuine exception, put `// rq-lint-allow: <reason>` on the line directly above the flagged construct.
