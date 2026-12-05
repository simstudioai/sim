---
name: add-settings-page
description: Add a new Sim settings page, or audit existing settings pages for design-system compliance with the shared SettingsPanel layout. Use when creating a settings tab, or when asked to check/clean up settings pages so they match the design system (consistent title, header, search, spacing).
---

# Settings Page (add / audit)

`.claude/rules/sim-settings-pages.md` is the contract (page shape, save/discard guard, resource row); read it first. This skill is the procedure.

## Mode A: Add a page

1. Register the section in `apps/sim/components/settings/navigation.ts`: the id in `UnifiedSettingsSection` and a `SETTINGS_SECTION_REGISTRY` entry (description verb-first, ~40–55 chars, product voice). Set its gating flags (`requiresHosted`, `requiresEnterprise`, …) on `unified`, or the page shows to users who shouldn't see it; add `planes` only if it also exists on a standalone plane. Then wire it in `SECTION_MODULES` (`settings/section-warmers.ts`) and the `effectiveSection` switch in `settings/[section]/settings.tsx`. Copy a neighbouring section.
2. Build the body inside `SettingsPanel` per the rule file; editable state uses the shared save/discard stack.
3. Run the local gate.

## Mode B: Audit pages

Each grep lists candidates; review every match.

1. Hand-rolled shells: `git grep -n "flex h-full flex-col bg-\[var(--bg)\]" -- 'apps/sim/**/settings/**' 'apps/sim/ee/'`. Expected: the workspace/organization `settings/layout.tsx` shells, `settings-header.tsx`, entitlement/loading gates, and `CredentialDetailLayout`. A detail sub-view passes `back` to `SettingsPanel`; anything else renders through it.
2. Hand-rolled titles: `git grep -n "text-\[var(--text-body)\] text-lg" -- 'apps/sim/**/settings/**' 'apps/sim/ee/'`. The only title is the `<h1>` in `settings-header.tsx`; a non-heading value at that size is fine.
3. Each page imports `SettingsPanel`, and its description matches its peers in length and voice.
4. Save/Discard go through `saveDiscardActions()` and `useSettingsUnsavedGuard`; `beforeunload` should only appear in `use-settings-browser-navigation.ts`.
5. Fix with the smallest structural change: never touch handlers, state, queries or gate returns. Diff each file and confirm the change is purely structural.

## Mode C: Migrate rows to `SettingsResourceRow`

1. Find hand-rolled rows: `git grep -n "truncate text-\[var(--text-body)\] text-sm" -- 'apps/sim/app/workspace/' 'apps/sim/ee/'`. Each match outside `settings-resource-row.tsx` is a row to migrate or a genuinely different shape (multi-line body, columns, grid) that stays bespoke: decide and say which.
2. Convert per "The resource row". Unlike Mode B this may change conditional rendering (a permission gate becomes `onClick={can ? … : undefined}` + `navigable={can}`): verify the gated state has no clickable affordance left.
3. Anything the old row rendered beside the title (badge, timestamp, transport label) moves to `description` or `badge`: the title truncates as one unit and would ellipsise it away.
4. Diff every converted block for lost props, conditions and `key` placement.
