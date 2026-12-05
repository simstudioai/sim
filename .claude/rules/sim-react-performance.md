---
description: Behavior-preserving React render-performance idioms
paths:
  - "apps/sim/**/*.ts"
  - "apps/sim/**/*.tsx"
  - "packages/emcn/**"
  - "packages/workflow-renderer/**"
---

# React and Render Performance

Effect, state, memo and callback refactors change render timing: verify them in the running UI, never mass-apply.

- Lazy-init refs holding objects: `useRef<Map<string, Item> | null>(null)` then `ref.current ??= new Map()`, not `useRef({...})`. Refs never go in dependency arrays; primitives need no lazy init.
- Hoist values and functions that capture nothing from component scope to module scope when it removes a real per-render allocation or unblocks child memoization; hoisting a one-line handler is churn.
- In loops and hot renders over non-trivial lists, build a `Map`/`Set` once instead of repeated `.find`/`.includes`. `new Map(arr.map(...))` keeps the last duplicate, so guard `if (!map.has(k))` to keep `.find()`'s first-match.
- Never `sort()`/`reverse()` an array you don't own (a React Query cache array is shared state); copy first with `[...items].sort()`.
- Run independent awaits with `Promise.all`; keep them sequential only when a later call uses an earlier result or the order is deliberate (rate-limited batches, retries, write-then-read).
- When async work can outlive an execution, session, or resource, capture its ownership token before the first `await` and end the lifecycle by exact-token match. Never re-adopt the current owner in delayed cleanup: a replacement may own the scope by then. Current-owner adoption is only for synchronous user actions that explicitly stop the lifecycle.

## Prefetch on intent

- For long lists of dynamic destinations, don't viewport-prefetch every row, and don't assume `router.prefetch()` warms the full route (Next 16 uses the automatic/PPR strategy). Gate `<Link prefetch={true}>` behind hover (a short, cancelable dwell) or keyboard focus, and prefetch server state with the consumer's shared React Query options. `touchstart` isn't intent (it starts scrolling); let the real click start the request.
- A speculative failure must not poison a later visit when the app disables `retryOnMount`: remove only that failed query while inactive, keep failures visible to mounted consumers, and set the shared options to `retryOnMount: true`. Never carry placeholder data between protected resource keys (workspace A to B); an explicit loading state is truthful.
- A surface that omits `loading.tsx` to keep the current view mounted until its peer is ready must warm both the full route and its critical data on intent; otherwise keep the loading boundary.
