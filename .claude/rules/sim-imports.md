---
description: Import patterns for the Sim application
paths:
  - "apps/sim/**/*.ts"
  - "apps/sim/**/*.tsx"
---

# Import Patterns

- A folder with 3+ exports gets an `index.ts` barrel; import from the barrel, not the file.

## Code-splitting through barrels

- `lazy(() => import(...))` the deep module path, never the barrel, and delete the now-dead barrel re-export. `apps/sim` has no `"sideEffects": false`, so while any sibling imports the barrel, webpack can keep the re-export edge and drag the heavy module back into the initial chunk. Verify with a production bundle diff, not by reading the `lazy()` call.
- Wrap the lazy component in a local `<Suspense>` (`fallback={null}` is right here) so its suspension doesn't flash the whole route. A forwarded `ref` is `null` during the fallback window, so consumers guard it.
