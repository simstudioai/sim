---
description: Component patterns and structure for React components
paths:
  - "apps/sim/**/*.tsx"
---

# Component Patterns

- `'use client'` only when the component uses hooks or browser-only APIs. Every component has a props interface. Order inside: refs → external hooks → store hooks → custom hooks → state → `useMemo` → `useCallback` → `useEffect`.
- Extract a component at 50+ lines, 2+ consuming files, or its own state/logic; keep it inline when it's under 10 lines, single-use, and presentational. Prefer semantic HTML (`aside`, `nav`, `article`).
- When splitting one collection into several (`fileIds`/`folderIds`), partition in one pass inside one `useMemo`, not one memo per bucket.

## react-doctor

Its diagnostics are hypotheses: confirm against the code and preserve behavior. Repo-specific false positives to leave alone:

- `no-barrel-import`: barrels are the repo convention.
- `rerender-state-only-in-handlers`: false when the state is an effect dependency.
- `no-render-in-render`: a helper called inline (`{renderRow()}`) is reconciled by position and doesn't remount. Extracting it is churn that can regress focus and scroll; apply only to a component genuinely defined during render, or a stateless, ref-free helper whose closures become a small prop set.
- `async-await-in-loop` on an upload/progress loop that's sequential on purpose (per-item progress, backpressure).
- Broad refactors (`prefer-useReducer`, `no-giant-component`) are out of scope for a perf pass: note them, don't churn.
