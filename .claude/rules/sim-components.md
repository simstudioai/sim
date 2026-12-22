---
description: Component patterns and structure for React components
paths:
  - "apps/sim/**/*.tsx"
---

# Component Patterns

## Structure

```typescript
'use client' // only when the component uses hooks or browser-only APIs

const CONFIG = { SPACING: 8 } as const

interface ComponentProps {
  requiredProp: string
  optionalProp?: boolean
}

export function Component({ requiredProp, optionalProp = false }: ComponentProps) {
  // Order: refs → external hooks → store hooks → custom hooks → state → useMemo → useCallback → useEffect → return
}
```

- Every component has a props interface.
- Extract a piece into its own component when it is 50+ lines, used in 2+ files, or has its own state/logic. Keep it inline when it is under 10 lines, single-use, and purely presentational.
- Prefer semantic HTML (`aside`, `nav`, `article`).
- Optional-chain callbacks: `onAction?.(id)`.

## Shared UI before new UI

Before building a row, list, picker, spinner, empty or error state, composer, find bar or page frame, use the one form in `sim-styling.md` → "The sanctioned forms". App-level shared components:

- `LoadingStatus` (`@/components/ui/loading-status`): a view's centred loading line.
- `ResourceLoadError` (`…/components/resource/components/resource-empty-state`): every load failure. The same barrel holds `ResourceEmptyLine` (a resource page's one empty line) and `ResourceNoResults` (a search or filter that matched nothing).
- `EmptyState` (`@/components/empty-state/empty-state`): a view-level notice (an access gate, a missing item) as a title and a muted line on the content edge; never for a list that is merely empty.
- `Resource` / `Resource.Header` / `Resource.Table` (`…/components/resource/resource`): workspace resource pages and organization pages.
- `READING_COLUMN_CLASS` (`@/app/o/[organizationId]/components/reading-column`): an organization reading view's column.
- `UserInput` (`…/home/components/user-input`): the one chat composer, for workspace chat and every organization Home mode that chats (Agent, Assistant). Search mode's field is `SearchInputBar`, in the same Home frame (`OrganizationLanding`).
- `FindBar` (`…/components/find-bar`): find in a table, file or the browser (`docked`).

When a pattern recurs and nothing covers it, add it once (to `@sim/emcn` when it is chrome) and migrate the copies.

## List-render performance

When rendering or sorting a list of rows against a lookup collection (members, folders, tags), keep the per-row work O(1):

- **Precompute a lookup `Map` once** (`useMemo` over the collection) and read `byId.get(id)` in the sort comparator, `.map(...)`, and cell builders. A `.find` inside a sort comparator is O(n²·log n). Depend downstream memos on the derived `Map`, not the raw array. Map-building and copy-then-sort rules: `sim-react-performance.md`.
- **Partition in a single pass** — when splitting one collection into several (`fileIds`/`folderIds`), do one `for…of` pushing into each bucket and return `{ a, b }` from a single `useMemo`, not two memos that each `map→filter→map` the same source twice.

## react-doctor (`bunx react-doctor`) — apply the wins, skip the false positives

react-doctor diagnostics are hypotheses, not verdicts — confirm against the code before acting, and preserve behavior. Known repo-specific false positives to NOT "fix":

- `no-barrel-import` — barrel imports are the repo convention (see sim-imports.md, "Barrel Exports"). Keep them.
- `js-tosorted-immutable` — won't-fix anywhere; `tsc` rejects the ES2023 array methods, because no tsconfig raises `lib` past ES2022.
- `rerender-state-only-in-handlers` / "state set but never rendered" — a false positive when the `useState` is consumed by a `useEffect`/`useLayoutEffect` dependency (the effect must re-run on change). Only convert to a ref when nothing reads the value reactively.
- `no-render-in-render` — a helper *called inline* (`{renderRow()}`) is reconciled by position and does **not** remount, so extracting it to a component is usually pure churn and can regress behavior (prop-drilling many closures, focus/scroll loss on the inner `<input>`). Apply it only when the helper is genuinely a *component defined during render*, or when the move is mechanical (a stateless, ref-free helper whose closures become a small, explicit prop set).
- `async-await-in-loop` on an upload/progress loop where sequential execution is intentional (per-item progress, server backpressure) — leave it.
- Broad refactors (`prefer-useReducer` for many `useState`, `no-giant-component` splits) — out of scope for a perf pass; note, don't churn.
