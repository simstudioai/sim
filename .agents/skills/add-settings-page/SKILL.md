---
name: add-settings-page
description: Add a new Sim settings page, or audit existing settings pages for design-system compliance with the shared SettingsPanel layout. Use when creating a settings tab, or when asked to check/clean up settings pages so they match the design system (consistent title, header, search, spacing).
---

# Settings Page (add / audit)

Settings page chrome (header bar, scroll region, content column, nav-driven
title + description) is owned by the `settings/[section]/layout.tsx` shell. Each
page renders through **`SettingsPanel`**, which registers the page's header data
(actions, search, back) with that shell and renders only the body. The full
convention lives in `.claude/rules/sim-settings-pages.md` — read it first; this
skill is the procedure.

Key paths:
- Chrome shell: `apps/sim/app/workspace/[workspaceId]/settings/[section]/layout.tsx` (`SettingsHeaderShell`)
- `SettingsPanel` registrar: `apps/sim/components/settings/settings-panel.tsx`
- Nav metadata (titles + descriptions): `apps/sim/components/settings/navigation.ts`
- Section switch + provider: `apps/sim/app/workspace/[workspaceId]/settings/[section]/settings.tsx`
- Pages: `apps/sim/app/workspace/[workspaceId]/settings/components/<name>/<name>.tsx` and EE pages under `apps/sim/ee/<feature>/components/`

## Mode A — Add a new settings page

1. **Navigation.** In `navigation.ts`: add the id to `UnifiedSettingsSection`, then a
   `SETTINGS_SECTION_REGISTRY` entry with `label`, `icon`, and
   `unified: { id, description, group, order }` (description verb-first, ~40–55 chars,
   product voice per `.claude/rules/constitution.md`). Set gating flags
   (`requiresHosted`, `requiresEnterprise`, …) on `unified`, and add `planes` only if the
   section also exists on a standalone plane.
2. **Wire the switch.** Register the module in `SECTION_MODULES`
   (`settings/section-warmers.ts`), then add
   `const X = dynamic(() => SECTION_MODULES.x().then((m) => m.X))` and its case in the
   `effectiveSection` switch in `settings/[section]/settings.tsx`.
3. **Build the body inside `SettingsPanel`** per the rule's canonical page shape:
   `actions`, `search`, `children`, modal siblings in a fragment.
4. **If the page has editable state**, wire the shared save/discard stack exactly as in
   `.claude/rules/sim-settings-pages.md` "Save / Discard + unsaved-changes guard"
   (`saveDiscardActions()`, `useSettingsUnsavedGuard` before any early return).
5. **Verify:** the local gate in the root `CLAUDE.md` ("How your work is checked").

## Mode B — Audit existing settings pages

For each page component, confirm the checklist in `.claude/rules/sim-settings-pages.md`:

Each grep lists candidates; review every match against the expected ones named below.

1. Find hand-rolled shells that should be `SettingsPanel`:
   `git grep -n "flex h-full flex-col bg-\[var(--bg)\]" -- 'apps/sim/**/settings/**' 'apps/sim/ee/'`
   — expected matches: the workspace and organization `settings/layout.tsx` shells and the
   shared header shell (`components/settings/settings-header.tsx`); an entitlement/loading gate
   is also fine. `CredentialDetailLayout` (the `settings/secrets/[credentialId]` exception) is
   an exempt hand-rolled shell outside these pathspecs. A detail sub-view is never a match: it
   passes `back={{ text, icon: ArrowLeft, onSelect }}` to `SettingsPanel`. Anything else is a
   violation: render it through `SettingsPanel`.
2. Find hand-rolled title blocks:
   `git grep -nE "text-2xl|text-lg" -- 'apps/sim/**/settings/**' 'apps/sim/ee/'`
   — the only page title is the `<h1>` in `settings-header.tsx` (24px/500, `text-lg` on a
   detail sub-view) and `CredentialDetailLayout`'s; a non-heading value at that size (e.g. the
   credit balance in `ee/organization-usage/components/usage-credits.tsx`) is fine.
3. Find literal pixel text sizes (should be 0 — see "Type, spacing, radii, shadows" in
   `.claude/rules/sim-styling.md`):
   `git grep -nE "text-\[1[0-8]px\]" -- 'apps/sim/**/settings/**' 'apps/sim/ee/'`.
   Display type above the scale (`text-[40px]` hero headings) is deliberate and out of
   scope.
   Then the off-scale tokens (should be 0; settings text is `text-sm`, muted `text-caption`,
   and the 13px row/page description the shared components own):
   `git grep -nE "text-(small|base|md)\b" -- 'apps/sim/**/settings/**' 'apps/sim/ee/'`.
   Then hand-rolled shared states (each should be the shared form named in the rule):
   `git grep -nE "Loader|Skeleton|Load more|Previous|justify-between|ChipSwitch|\(\{.*length\}\)|\.\.\.'" -- 'apps/sim/**/settings/**' 'apps/sim/ee/'`
   — a pending control's spinner is `Spinner` and a loading section renders nothing; a
   load-more is `SettingsListPagination`; a label-and-control line is `SettingsRow`; an
   On/Off `ChipSwitch` is a `Switch` in a `SettingsRow` and a view switch is `ChipTabs`; a
   section header carries no count; copy uses `…`. A `justify-between` that is not a
   label-and-control line is fine.
   And body chips with a fill (`variant='primary'` outside a dialog footer or a form's own
   submit, `variant='destructive'` anywhere in a body): they rest quiet per the rule.
4. Check the page sits in the frame ("The frame" in the rule: 700px column, each section's
   rows in one bordered card, 24px apart):
   `git grep -nE "\-mx-2|max-w-page|w-\[[0-9]{3}px\]|grid-cols-3|rounded-(md|lg|xl) border" -- 'apps/sim/**/settings/**' 'apps/sim/ee/'`
   — a bleed offset left from the flat layout, a page widening the column, a fixed width or
   three-column grid that overflows ~658px of card, or a bordered box inside a card (one card
   per section). Also read each `SettingsSection`'s children: every direct child is one row,
   so a label, control and hint that belong together are wrapped in one `div`, and a
   `SettingsList` never sits inside a `SettingsSection`.
5. Confirm each page imports `SettingsPanel` and that its registry entry has an
   accurate `description` of consistent length with its peers, and no `docsLink`
   unless the page is one the rule's `docsLink` entry names.
   - Editable pages: confirm Save/Discard go through `saveDiscardActions()` and
     dirty is wired via `useSettingsUnsavedGuard` (called before early-return
     gates) — flag any hand-rolled Save button, `beforeunload`, or unsaved modal.
     `git grep -n "beforeunload" -- 'apps/sim/**/settings/**' 'apps/sim/ee/' 'apps/sim/components/settings/' ':(exclude,glob)**/*.test.*'`
     should only hit the centralized `use-settings-browser-navigation.ts`.
6. Fix each finding with the smallest structural change that satisfies the checklist;
   do not touch handlers, state, queries, or gate returns. A size fix swaps only the
   size class: `text-[12px]` → `text-caption`; `text-small` → `text-sm` for a label,
   value or title, `text-caption` for a muted secondary line; `text-base`/`text-md` → `text-sm`.
   A setting's own description belongs in `SettingsRow description`, never a hand-sized line.
7. **Verify the whole sweep:** the local gate in the root `CLAUDE.md`, plus the
   affected pages' tests. Diff each file against the base and confirm the change is
   purely structural before shipping.

## Mode C — Migrate a list to the one row pattern

Read "Lists: one row pattern" in `.claude/rules/sim-settings-pages.md` first — it is the
contract. Then, per page:

1. Find candidates:
   `git grep -nE "SettingsResourceRow|RowActionsMenu|ArrowRight|ChevronRight" -- 'apps/sim/**/settings/**' 'apps/sim/ee/'`
   plus hand-rolled rows (`rounded-lg p-2` flex rows, a `MoreHorizontal` trigger, an arrow
   icon at a row's end). Every match is a list to convert, a settings field row (stays in
   `SettingsSection`), or a real data table (stays a table) — decide which, and say so.
2. Wrap the rows in `SettingsList` (`title`, `empty`, header `actions` as quiet chips — move
   a header `...` menu's items there) and render each as an emcn `ActivityRow`.
3. Classify every row: opens a record → selectable (`href`/`onOpen`/`render`), and move its
   `...` items and trailing chips to the record's detail header; no detail → `readOnly` with
   visible quiet buttons, destructive left with `DESTRUCTIVE_HOVER_CLASS` and its confirm
   dialog, friendliest right; more than three actions → one `RowActionsMenu` on every row of
   that list. Never drop a capability: list each action's old and new place.
4. Verify: the local gate, the page's tests (a test that clicked a removed `...` now clicks
   the visible button), and a diff read of every converted block for lost props,
   conditions, and `key` placement.
