---
name: implement-platform
description: Build, change, consolidate, remove or review any Sim frontend UI — the Platform's product routes in apps/sim/app/(product), the EMCN packages, the desktop renderer, and legacy screens on @sim/emcn-legacy (including the account and self-hosted settings pages). Use whenever a change touches a page, a component, styling, copy or a settings page.
---

# Implement Sim frontend

Read [the frontend contract](../../../apps/sim/app/(product)/AGENTS.md) first: it is the one set of rules, and the checks enforce it. What each page holds comes from [the Platform brief](../../../docs/platform-brief.md). For a screen still on `@sim/emcn-legacy`, also read [references/legacy.md](references/legacy.md). For React mechanics, use the `react-best-practices` skill.

1. **Establish scope on the real route.** Find the product entry, the interaction and every consumer it touches. When rebuilding an existing flow, trace the old navigation target, its access gate and the actions its viewer can reach, and decide from that which controls the new page needs. For organization Settings, work from the Settings rows of [the parity ledger](../../../apps/sim/app/(product)/_docs/org-parity.md).
2. **Resolve intent.** The brief and the latest explicit direction from the design owner govern; the running product shows the current state. For Paper-backed work, load the Paper MCP's guide (`get_guide`, topic `paper-mcp-instructions`) and locate the Shared or Platform master and its product uses. Say which sources you could not verify.
3. **Choose the owner.** EMCN is frozen: compose its components as they stand, by their Base UI names, through their named props. A label, icon, count or width is composition, never a variant. Unique anatomy and its CSS Module go together in `_components/<component>/`, written only in registry tokens; a page file holds no styling. A part a second feature needs moves to the nearest shared product owner and both callers import it from there. On a legacy screen, fix it with the legacy library; never move legacy code into EMCN.
4. **Trace the full change.** For a consolidation, map every consumer to its replacement, then delete the obsolete implementation, export, variant, styles and registrations. For a deletion, also check menus, preferences, fixture data and tests that existed only for it. Data and logic go in `_lib/data`, pure helpers in `_lib/shared`, and organization links through `surfaceHref`. Before moving files across packages or renaming widely, merge the base branch so parallel work lands first.
5. **Verify where people use it.** Run the checks in the contract's Verification section; every failure names its rule and the paragraph that states it. Render the changed route with empty, full and long data, in both themes, at intermediate widths, with keyboard and pointer, and check the open popup where space is tight. For shell, panel or desktop work, exercise the real Electron window. A separate worktree is a separate copy of the code: check which checkout serves the preview.
6. **Keep decisions durable.** When an approved correction changes a shared rule, change the contract and its check together. Record a feature-specific decision with the feature.

## Generated sources

| Source changed | Command |
| --- | --- |
| Paper Shared tokens and type masters | `bun scripts/sync-platform-foundations.ts <tokens.json> <registry.json> <styles.json>` (`--check` compares without writing) |
| Paper Shared and Platform master anatomy | `bun scripts/sync-platform-recipes.ts <paper-references-directory> <exports-directory>` |
| Provider metadata, connection definitions, skills, templates or registry icons | `bun scripts/sync-platform-integration-metadata.ts` (`bun run check:platform-integration-metadata` checks) |
| The permission-group editor's catalog | `bun scripts/sync-platform-permission-catalog.ts` (`bun run check:platform-permission-catalog` checks) |
| EMCN's public surface, after the design owner changes it | `bun run check:emcn-surface -- --update` |

Keep raw Paper exports local: they may hold private example content.

## Review mode

When `cleanup` or a reviewer asks for a read-only review, skip the steps above:

1. Read the contract, and [references/legacy.md](references/legacy.md) for any file on `@sim/emcn-legacy`.
2. Check every file in scope against them: each job uses its one pattern, EMCN is composed as it stands, page files hold no styling, values come from the registry, loading paints nothing, data and logic sit in `_lib/data` or `_lib/shared`, and copy follows the Copy section. On a legacy screen, also check it at 320px and 390px with touch, then on desktop: navigation, main actions and dismissal stay reachable without hover.
3. Run `bun run check:platform-design`, `check:platform-css` and `check:boundaries`; each failure is a finding.
4. Return each finding as file, line, the rule it breaks (the contract's heading, or the legacy reference's) and the exact before and after. Edit nothing unless the caller asked for `fix=true`.
