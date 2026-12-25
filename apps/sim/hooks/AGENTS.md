# Hooks Scope

Applies to the hooks in this folder; a hook elsewhere (`apps/sim/**/hooks/**`, `apps/sim/**/use-*.ts`) follows the same rule file. Read `.claude/rules/sim-hooks.md` before writing one (structure order, refs for stable deps, `useCallback` for returned operations, state shape). Server data belongs in React Query: `.claude/rules/sim-queries.md`.
