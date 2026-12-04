---
description: Shareable client view-state lives in the URL via nuqs
paths:
  - "apps/sim/**/search-params.ts"
  - "apps/sim/lib/url-state/**"
  - "apps/sim/hooks/{use-url-sort,use-debounced-search-setter,use-resource-list-preferences}.ts"
  - "apps/sim/**/use-*-filters.ts"
  - "apps/sim/**/use-settings-search.ts"
---

# URL State (nuqs)

URL state uses `nuqs`; `NuqsAdapter` is wired once in `apps/sim/app/layout.tsx`. The URL is only for state that is shareable, bookmarkable, discrete, low-frequency, and small.

## Rules

- Read with nuqs, never `useSearchParams().get` or `new URLSearchParams(location.search)`. Mutate the current path's query with the nuqs setter, never a hand-built query plus `router.replace/push` or `window.history.*State`.
- Never duplicate URL state into a store synced by effects or `popstate`.
- Validate params with nuqs parsers, not zod.
- Exempt: `URLSearchParams` that builds an outbound href, cross-path `router.push`, and read-once signals (`token`, `callbackUrl`, `redirect`, `error`, invite `new`…), which stay on `useSearchParams`.
- Files/Tables/Knowledge may remember the last filter/sort via `useResourceListPreferences`: nuqs stays authoritative, storage is read once on clean entry (an explicit URL param wins, even at the default), and gestures write the complete snapshot to both. Never sync with effects. Search and folder stay URL-only.

## Parsers (`search-params.ts`)

- Co-locate a `search-params.ts` per feature and import parsers from `nuqs/server`, so client hooks and `createSearchParamsCache` share one map.
- `.withDefault` on every parser; a deliberately nullable one gets a comment saying why. For a dynamic default ("today"), make the param nullable and derive `param ?? today` in the hook, so a clean URL means the dynamic default.
- `history: 'push'` only for navigations (folder change, opening an entity). `shallow: false` only when a Server Component must re-read the param.
- URL keys are short, stable, kebab-case; remap camelCase map keys with `urlKeys`. Renaming a key breaks shared links.
- Rate-limit writes with `limitUrlUpdates: throttle/debounce`, not the deprecated `throttleMs`.
- A parser shared across surfaces with different defaults (`parseAsTimeRange`) parses unknown tokens to `null`, never one surface's default.
- Literal values use `parseAsStringLiteral`. A `createParser` for a non-`===` value (array, object, `Date`) must define `eq`, or `clearOnDefault` never strips the default.
- Date-only params serialize `yyyy-MM-dd`. `parseAsIsoDate` is UTC and shifts the day ±1 in non-UTC zones when your math is local (`date-fns`); use a local-calendar `createParser` with `eq` there.

## Components

- nuqs hooks need a `<Suspense>` boundary. On a page entry the fallback is the route's co-located `loading.tsx`, never `null` (exemplar: `app/workspace/[workspaceId]/knowledge/[id]/page.tsx`). An inner `lazy()` boundary uses `fallback={null}`; a continuity peer switch (`sim-react-performance.md`) omits only the route `loading.tsx`.
- Deep-link an entity by id only and derive the object from the loaded list. Open only when the id resolves to a loaded entity (a stale id falls back to the list); a create flow stays in local state. Open with `push`, close with `{ history: 'replace' }`, and clear detail-scoped params (its tab) in the same tick.
- A component that mounts both as a page and inside a modal (`BYOKKeyManager`) exposes controlled `searchTerm`/`onSearchTermChange` props; never bind the URL inside a component that can mount outside its destination.
- Ephemeral deep links (`?connect=oauth`) are read once behind a `useRef` guard, then stripped with `setParam(null, { history: 'replace', scroll: false })`. Write the options explicitly: some groups (`filesUrlKeys`) default to push.

## Sort convention

Sort is two scalar params, `sort` + `dir`, via `createSortParams` (`@/lib/url-state`) and `useUrlSort`. Omit the default only when "no sort" differs from sorting by the fallback column (document chunks). Free-form columns (`tables/[tableId]`) use `parseAsString` with the shared `SORT_DIRECTIONS`.

## Debounced text inputs

Text search uses `useDebouncedSearchSetter` (`@/hooks/use-debounced-search-setter`): the input reads the instant value, only the URL write is debounced. Never write a trimmed value to a param controlling the input (it eats the trailing space mid-typing). Feed queries and expensive filters `useDebounce(urlSearch, SEARCH_DEBOUNCE_MS)`, not the instant value.

## Workflow editor carve-out

Workflow editor (`w/**`) state stays in Zustand: anything socket-coupled, high-frequency, viewport, or a persisted preference (cursor, selection, pan/zoom, drag and resize, diff staging, panel `activeTab`, canvas mode). The panel editor's `currentBlockId` is the one shareable candidate, but it's entangled with panel-open orchestration: adding a param for it is a new feature verified against a live socket, not a sweep item. When in doubt, flag rather than migrate.
