---
description: Custom hook patterns and best practices
paths:
  - "apps/sim/**/use-*.ts"
  - "apps/sim/**/hooks/**/*.ts"
---

# Hook Patterns

- Hooks take a props interface. Hold callbacks in refs for stable dependencies and wrap returned functions in `useCallback`.

## State shape

- Never mirror a prop into state with `useState(prop)` + a syncing effect: a prop change clobbers in-progress edits. Use the prop directly, remount with a `key`, or, to seed local state only on a transition (a modal opening), adjust during render with a prev-value tracker:

  ```typescript
  const [prevOpen, setPrevOpen] = useState(open)
  if (prevOpen !== open) {
    setPrevOpen(open)
    if (open) setName(initialName)
  }
  ```

  The guard is mandatory (an unguarded set in render loops forever), set the tracker inside it, and set only this component's state. Hold the tracker in `useState`, not a ref: reading or writing `ref.current` during render is forbidden and not concurrent-safe. The initial value decides mount behavior: seed a sentinel the live value can't equal (`useState<T | null>(null)` when `T` excludes `null`) when the replaced effect acted on mount, or that action is silently dropped. Place it before any early return.
- Convert `useState` to `useRef` only when the value is never read in render and never a hook dependency; a ref that feeds render goes stale.
- Model mutually exclusive flags as one `status` enum (`'idle' | 'verifying' | 'verified' | 'error'`) and derive booleans.
- Read `mutation.isPending`/`isSuccess` directly and reset with `mutation.reset()`; never copy them into state. A phase the mutation doesn't cover (a captcha gate before `mutate()`) is not a duplicate.

## Query-backed forms

When query data seeds an editable form, don't copy it into draft state in an effect. Render loading chrome in an outer component, then mount a form child keyed by the resource id once data exists, and initialize its state lazily from props, so every draft, dialog and upload state resets together when the resource changes. Keep independent queries in the outer component so they fetch in parallel.
