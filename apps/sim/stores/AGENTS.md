# Stores Scope

Applies to the Zustand stores in this folder; a store elsewhere (`apps/sim/**/stores/**`, `apps/sim/**/store.ts`) follows the same rule file. Read `.claude/rules/sim-stores.md` before editing a store: authoring rules (`devtools`, `persist` + `partialize`, `reset()` + `registerUserDataReset`, `_hasHydrated`) and the workflow value state invariants (`useWorkflowStore` vs `useSubBlockStore`, tri-state merge, `collaborativeSetSubblockValue`).
