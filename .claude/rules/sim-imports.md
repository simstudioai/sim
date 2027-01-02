---
description: Import patterns for the Sim application
paths:
  - "apps/sim/**/*.ts"
  - "apps/sim/**/*.tsx"
---

# Import Patterns

## Absolute Imports

Always absolute (`@/…` or `@sim/*`). The one relative form is a barrel `index.ts` re-exporting its own siblings (`export { X } from './x'`). `check:source-conventions` ratchets this per file.

## Barrel Exports

Use barrel exports (`index.ts`) when a folder has 3+ exports. Import from barrel, not individual files.

```typescript
// ✓ Good
import { LogDetails, LogRowContextMenu } from '@/app/workspace/[workspaceId]/logs/components'

// ✗ Bad
import { LogDetails } from '@/app/workspace/[workspaceId]/logs/components/log-details/log-details'
```

## Code-splitting through barrels

When you `lazy(() => import(...))` a component to keep it out of a route's initial bundle, import the **deep module path**, never the barrel, and **delete the barrel's re-export** of it. `apps/sim/package.json` has no `"sideEffects": false`, so while any sibling imports the barrel, a leftover `export { Foo } from './foo'` drags `Foo` back into the initial chunk. Verify with a production bundle diff.

```typescript
// ✓ Good — deep lazy import + no barrel edge left behind
const MothershipView = lazy(() =>
  import('@/app/workspace/[workspaceId]/home/components/mothership-view/mothership-view').then(
    (m) => ({ default: m.MothershipView })
  )
)
// (and remove `export { MothershipView } from './mothership-view'` from components/index.ts)
```

The chat view is split once for every host: the `…/home/components/mothership-chat` barrel exports the lazy `MothershipChat` and `prefetchMothershipChat` (call it on composer focus and hover). Only a host whose first paint is the transcript imports `mothership-chat/mothership-chat` directly (`check:source-conventions` `eager-mothership-chat`).

The workspace command palette is split the same way: the `…/sidebar/components/search-modal` barrel exports the lazy `SearchModal` (the sidebar's palette host) and `prefetchSearchModal`, and the sidebar renders it only while the palette is open. Only a host that is itself loaded on demand imports `search-modal/search-modal` or `integration-search-items` (the whole integration catalog and its icons) directly (`check:source-conventions` `eager-search-palette`).

Wrap the lazy component in a **local `<Suspense>`** so its suspension does not flash the whole route. During the fallback window a forwarded `ref.current` is `null`, so every consumer guards it (`if (!el) return` / `el?.`).

## No Re-exports

Only a barrel re-exports; import everything else from the module that declares it.

```typescript
// ✓ Good - import from where it's declared
import { CORE_TRIGGER_TYPES } from '@/stores/logs/filters/types'

// ✗ Bad - re-exporting in utils.ts then importing from there
import { CORE_TRIGGER_TYPES } from '@/app/workspace/.../utils'
```

## Import Order

`bun fmt` (`[fmt.sortImports]` in `bunfig.toml`) owns import order; `bun run format` autofixes it.

## Type Imports

`import type` for type-only imports.
