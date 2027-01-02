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
- **Landmarks**: every workspace and organization page has exactly one `main`, `WorkspaceChrome`'s content pane; a page, layout or overlay inside those routes renders a `div`, and only the access-denied shells that replace the chrome and `StandaloneConversationMain` (the extension's standalone quick chat, which renders outside the chrome) own a `main` of their own. A standalone page outside the chrome (a public page, the extension, the standalone settings shell) is its own shell and owns its `main` (`check:source-conventions` `main-landmark` fails a `<main>` or `role='main'` elsewhere under `app/workspace/[workspaceId]/` and `app/o/[organizationId]/`).
- Optional-chain callbacks: `onAction?.(id)`.

## Shared UI before new UI

Before building a row, list, picker, spinner, empty or error state, composer, find bar or page frame, use its one form in `sim-styling.md` → "The sanctioned forms". When a pattern recurs and nothing covers it, add it once (to `@sim/emcn` when it is chrome) and migrate the copies.

In the workflow editor, a sub-block's collapsible item (an input field, a tag, a filter or sort rule, a variable) is emcn's `CollapsibleCardRoot` (`collapsed?`) with `CollapsibleCardHeader` (`collapsed`, `onToggle`, and `actions` for its Add/Delete controls, which are `CardRowActions` from `…/sub-block/components/card-row-actions`: quiet 24px icon buttons, Delete with `destructive` (red only on hover), left out when `useCardRowEditing` says `hidden`; the title is a real toggle button with `aria-expanded` and the focus ring, and the actions are its siblings, never inside it) and `CollapsibleCardBody`, or the composed `CollapsibleCard`. A field label's row actions are 24px: `CopyButton` and the ⇄ `ModeToggle` (`…/sub-block/components/mode-toggle`) for a field's two input modes.

A blob the page made (an export, a generated file) is saved with `saveBlob(blob, fileName)` from `@/lib/uploads/client/download`, which attaches the anchor and revokes the object URL after the download starts; a stored workspace file downloads through `triggerFileDownload`. Never build the anchor by hand (`check:source-conventions` `blob-download` fails an object URL given a `download`).

List-render performance (lookup `Map`s, single-pass partitions, copy-then-sort) is in `sim-react-performance.md`.

## react-doctor (`bunx react-doctor`) — apply the wins, skip the false positives

react-doctor diagnostics are hypotheses, not verdicts — confirm against the code before acting, and preserve behavior. Known repo-specific false positives to NOT "fix":

- `no-barrel-import` — barrel imports are the repo convention (see sim-imports.md, "Barrel Exports"). Keep them.
- `js-tosorted-immutable` — won't-fix anywhere; `tsc` rejects the ES2023 array methods, because no tsconfig raises `lib` past ES2022.
- `rerender-state-only-in-handlers` / "state set but never rendered" — a false positive when the `useState` is consumed by a `useEffect`/`useLayoutEffect` dependency (the effect must re-run on change). Only convert to a ref when nothing reads the value reactively.
- `no-render-in-render` — a helper *called inline* (`{renderRow()}`) is reconciled by position and does **not** remount, so extracting it to a component is usually pure churn and can regress behavior (prop-drilling many closures, focus/scroll loss on the inner `<input>`). Apply it only when the helper is genuinely a *component defined during render*, or when the move is mechanical (a stateless, ref-free helper whose closures become a small, explicit prop set).
- `async-await-in-loop` on an upload/progress loop where sequential execution is intentional (per-item progress, server backpressure) — leave it.
- Broad refactors (`prefer-useReducer` for many `useState`, `no-giant-component` splits) — out of scope for a perf pass; note, don't churn.
