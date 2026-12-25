---
description: Behavior-preserving React render-performance idioms
paths:
  - "apps/sim/**/*.ts"
  - "apps/sim/**/*.tsx"
  - "packages/emcn/**"
  - "packages/workflow-renderer/**"
---

# React & Render Performance

Behavior-preserving idioms for components, hooks, and hot render paths; apply them freely. For the render-causing *effect/state* anti-patterns (derived state in effects, effect chains, state synced to a prop), use the dedicated skills: `/you-might-not-need-an-effect`, `/you-might-not-need-state`, `/you-might-not-need-a-memo`, `/you-might-not-need-a-callback`. Those refactors change render timing — verify them against the running UI, never mass-apply blind.

## Lazy-init refs that hold objects

`useRef(new Map())` / `useRef(new Set())` / `useRef({...})` allocates a fresh object on **every render** and throws it away — only the first is ever kept. Lazy-init instead so the allocation happens once.

```typescript
// ✗ Bad — allocates a new Map each render, discards all but the first
const cacheRef = useRef<Map<string, string>>(new Map())

// ✓ Good — allocated once, stable identity thereafter
const cacheRef = useRef<Map<string, string> | null>(null)
cacheRef.current ??= new Map()
```

Read `cacheRef.current` directly inside effects/handlers — refs are stable and never belong in a dependency array. A cheap primitive (`useRef(0)`, `useRef('')`, `useRef(null)`) needs no lazy init.

## Hoist static values and closure-free functions to module scope

A value or function declared inside a component is rebuilt every render. If it captures **nothing** from component scope (no props/state/refs), move it above the component at module scope. This skips the per-render allocation and keeps a stable identity so memoized children don't re-render.

```typescript
// ✗ Bad — rebuilt every render, new identity each time
function Toolbar({ mode }: ToolbarProps) {
  const TITLES = { create: 'Add', edit: 'Configure' } as const
  const handleWheel = (e: React.WheelEvent) => e.currentTarget.scrollBy(e.deltaX, e.deltaY)
  // ...
}

// ✓ Good — allocated once at module load
const TITLES = { create: 'Add', edit: 'Configure' } as const
function handleWheel(e: React.WheelEvent) {
  e.currentTarget.scrollBy(e.deltaX, e.deltaY)
}
function Toolbar({ mode }: ToolbarProps) { /* ... */ }
```

A closure-free function that IS wired through a ref sink or intentionally kept for stable identity may stay inline — hoisting a one-line `preventDefault` handler is churn, not a win. Hoist when it removes a real per-render allocation or unblocks child memoization.

## Pre-index with Map/Set for repeated lookups

`array.find()` / `array.includes()` / `array.indexOf()` scan the whole list each call. Inside a loop or a hot render path over a non-trivial list, that is O(n·m). Build a `Map` (for lookup-by-key) or `Set` (for membership) **once before** the loop, then look up in O(1).

```typescript
// ✗ Bad — find() re-scans outputs for every column
for (const child of columns) {
  const output = group.outputs.find((o) => o.columnName === getColumnId(child))
}

// ✓ Good — index once, then O(1) lookups
const outputByName = new Map<string, Output>()
for (const o of group.outputs) {
  if (!outputByName.has(o.columnName)) outputByName.set(o.columnName, o) // first wins, matches find()
}
for (const child of columns) {
  const output = outputByName.get(getColumnId(child))
}
```

Depend downstream memos on the derived `Map`, not the raw array. A `.find` inside a sort comparator is O(n²·log n). When splitting one collection into several (`fileIds`/`folderIds`), partition in one `for…of` pushing into each bucket and return `{ a, b }` from a single `useMemo`, not one memo per bucket that each re-walks the source.

Preserve `.find()`'s **first-match** semantics when duplicate keys are possible: `new Map(arr.map(...))` keeps the *last* entry, so guard with `if (!map.has(key))` when replacing a `.find()`. Skip this for tiny, cold arrays (a handful of items in an event handler) where the Map build costs more than it saves.

## Never mutate a shared array in place

The real bug to avoid is `array.sort()` / `array.reverse()` on an array you don't own — sorting a React Query cache array in place corrupts shared state. Always sort a copy:

```typescript
// ✗ Bad — mutates the (possibly shared) source array in place
return items.sort(compare)

// ✓ Good — sorts a throwaway copy, source untouched
return [...items].sort(compare)
```

**Never use `toSorted()` / `toReversed()` / `with()` / `toSpliced()`.** They are ES2023 runtime methods that Next/SWC does not polyfill, and the supported browsers include ones without them (iOS 15 throws `x.toSorted is not a function` and crashes the page). Use `[...arr].sort()`. Every tsconfig keeps `"lib"` at or below ES2022 so `tsc` rejects them on a typed receiver; never raise it. `check:utils` fails a tsconfig that raises it and matches `toSorted`/`toReversed`/`toSpliced` in source (tsc accepts any method on an `any` receiver). `.with` on an `any` receiver is caught by neither, so type a parsed array before copying from it.

## Run independent awaits in parallel

Sequential `await`s that don't consume each other's result serialize latency for nothing — in an async Server Component or a route handler this directly delays the response. Kick them off together with `Promise.all` and destructure.

```typescript
// ✗ Bad — waits for params, then separately waits for searchParams
const { id } = await params
const { kbName } = await searchParams

// ✓ Good — one combined wait
const [{ id }, { kbName }] = await Promise.all([params, searchParams])
```

Only keep awaits sequential when a later call genuinely uses an earlier result, or when the ordering is deliberate (rate-limited batches, retry loops, write-then-read).

## One request per org, not per workspace

Org admins reach dozens of workspaces, so a request per workspace multiplies: a dozen lists per
workspace becomes hundreds of requests per load, and every navigation queues behind them.

- **Read across workspaces with one org-scoped contract and use case**: only the workspaces the
  caller can read, only the fields shown, paged and searched on the server. `check:react-query`
  (`workspace-query-fanout`) flags `useQueries` or `useSuspenseQueries` mapping a workspace list inline; a hoisted array or one query-running
  component per workspace is caught only in review.
- **Load on intent**: when the menu opens or its trigger is typed, and only the picked workspace
  when one is enough. Mount and autofocus are not intent.

## Carry exact lifecycle ownership across async boundaries

When asynchronous work can outlive an execution, session, or resource instance, capture its
opaque ownership token before the first `await` and pass that exact token through completion and
error cleanup. Never re-adopt the current owner from delayed cleanup: a replacement may now own
the same scope. End the lifecycle by exact-token match, and clear shared state only when that end
succeeds. Current-owner adoption is reserved for synchronous user actions that explicitly stop
the current lifecycle.

## Prefetch dynamic destination lists on intent

For long lists of dynamic destinations, do not viewport-prefetch every row and do not assume
`router.prefetch()` warms the full route: in Next 16 it uses the automatic/PPR strategy. Gate
`<Link prefetch={true}>` behind deliberate hover or keyboard focus, and prefetch destination
server state with the consumer's shared React Query options. A short, cancelable hover dwell
avoids drive-by downloads. Do not treat `touchstart` as intent because it also begins scrolling;
let the actual unmodified click start the data request.

Wrapped links count too: give a row or wrapper component a `prefetch` prop and pass
`prefetch={false}` from long lists. Link straight to the destination, not a route that redirects.

A speculative failure must not poison a later visit when the app default disables
`retryOnMount`: remove only that exact failed query while it is inactive, keep failures visible
to mounted consumers, and set the shared options to `retryOnMount: true` so a quick-click failure
can recover after the user leaves and returns. Never carry placeholder data between protected
resource keys (for example, workspace A to workspace B); an explicit loading state is truthful.

If a continuity-focused surface intentionally omits `loading.tsx` so the current view remains
mounted until its peer is ready, the intent path must warm both the full route and its critical
data. Otherwise keep the loading boundary so dynamic navigation remains responsive.
