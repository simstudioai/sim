---
description: Zustand store patterns and the workflow value state invariants
paths:
  - "apps/sim/**/store.ts"
  - "apps/sim/**/stores/**/*.ts"
---

# Zustand Stores

- Wrap new stores in `devtools` with a `name`. Use `persist` only when data must survive reload; exclude transient flags (`isResizing`, drag/hover state, `_hasHydrated`) from `partialize`.
- A store holding user- or session-scoped data defines `reset()` and registers it at module scope with `registerUserDataReset('<store-id>', …)` (`@/stores/user-data-reset-registry`), so sign-out and identity changes clear it.

## Workflow value state

`useWorkflowStore` holds block structure (plus a hydration-time copy of each subblock value) and `useSubBlockStore` holds live values, so per-keystroke edits don't re-render the canvas.

- The structure's `subBlocks[*].value` is stale after any edit. Read current values via `mergeSubblockState` (`@/stores/workflows/utils`), `mergeSubblockStateWithValues` (`@sim/workflow-persistence/subblocks`), or the subblock store. Exception: condition/router dynamic-handle subblocks dual-write the structure (`syncDynamicHandleSubblockValue`).
- Merge is tri-state: a key present in the subblock store wins, including `null` ("explicitly cleared"); absent or `undefined` falls back to the structure. Never add merge logic elsewhere; extend the shared merge.
- Every subblock-store write goes through `collaborativeSetSubblockValue` (or its batch form) so the value is persisted. A write that skips persistence diverges from the DB draft that deploy snapshots, producing phantom "Update" states that clear on refresh. Local-only hydration writes are allowed only when change detection compensates, and the exemption list in `workflows/subblock/store.ts` records which; keep it in step.
- Change detection (`lib/workflows/canonical/`) equates a blank value with the field's declared `defaultValue`, nothing more. If you can't name the declared default your write matches, it isn't exempt.
- Deploy materializes declared defaults into `webhook.providerConfig`; reading a derived artifact back into the store writes values the draft doesn't have. Don't read derived artifacts back.
