---
description: Settings page layout and SettingsPanel design-system compliance
paths:
  - "apps/sim/app/workspace/*/settings/**"
  - "apps/sim/app/o/*/settings/**"
  - "apps/sim/app/workspace/*/{integrations,skills,upgrade}/**"
  - "apps/sim/app/workspace/*/components/{resource-tile,credential-detail}/**"
  - "apps/sim/components/{settings,permissions}/**"
  - "apps/sim/ee/**/components/**"
---

# Settings Pages

Every settings section renders through `SettingsPanel` (`@/components/settings/settings-panel`); the `settings/[section]/layout.tsx` shell owns the header bar, scroll region, content column, title, description, and page search. Sections pass data, never chrome: no hand-rolled shell div, header bar, scroll container, `max-w-[48rem]` column, `<h1>` title block, or search input. Detail sub-views (a selected MCP server, permission group, retention policy) render through `SettingsPanel` too, with `back`, `title`, and `actions`; a tab bar is the first body child. Entitlement, loading, and upgrade gates keep their own chrome. The lone exception is the route-based credential detail (`settings/secrets/[credentialId]`), which keeps `CredentialDetailLayout`.

## Header

- Title and description come from navigation metadata in `components/settings/navigation.ts`. A new section's description is verb-first, one line, ~40–55 chars, in the product voice.
- A top-level page's header identity stays stable while data loads: never swap navigation metadata for client-fetched copy after first paint. Put data-dependent context in the body.
- Use the `search` prop for a standalone search. When search shares a row with sort, filters, or a date picker, render that whole row in `children` and omit the prop.
- A label that flips while pending (`Delete` → `Deleting...`) needs a stable `id`, or the chip remounts mid-action.
- Order is handled by `orderHeaderActions()` (secondary → `id:'delete'` → `id:'discard'` → primary), so array order doesn't matter, and the primary chip is always right-most even when it isn't Save. `CredentialDetailLayout` takes a `ReactNode`, so chips you write directly keep your order: put `<SaveDiscardChips>` last.
- In `CredentialDetailLayout` headers, route every chip except the back `ChipLink` and self-contained buttons with their own file input and pending state (e.g. `SkillImportButton`) through `<SettingsActionChips>`, so tone, icon, variant, and tooltip handling can't drift between the two shells.

## Delete

- Delete lives in the detail header as `{ id: 'delete', text: 'Delete', onSelect }` behind a `ChipConfirmModal`: a plain chip, never `textTone: 'error'`, never unconfirmed. The `id` places it (a page with no primary must not leave a destructive chip in the primary slot) and keeps it mounted through `Deleting...`.
- `variant: 'destructive'` is only for actions destructive at scale (`Delete all`, `Sign out all members`). Removing the single resource you're viewing is already confirmed by the modal.
- A list row has no Delete when the resource has a detail page.

## The resource row

- A resource list row (anything with an identity: tool, server, key, credential) is `SettingsResourceRow`. Never wrap it in your own `<button>` or `<Link>`; that's what `onClick`/`href` are for. Prefer `href` for routes so the row keeps prefetch, middle-click, and open-in-new-tab.
- `navigable` draws the one chevron. Never import an arrow: `lucide-react` and `@sim/emcn/icons` ship visibly different glyphs. Bespoke rows use `RESOURCE_ROW_ARROW_CLASSES`.
- Chevron vs `...` menu isn't a taste call. Opens a detail page → `navigable`, whole-row click, no row Delete. No detail page → `RowActionsMenu` in `trailing`, no chevron. Never both.
- `trailing` is for interactive controls (it sits above the hit area); `badge` is for decoration (click-through). A badge in `trailing` turns the row's right edge into a dead zone.
- Around `SettingsResourceRow`s use `RESOURCE_LIST_STACK`/`RESOURCE_LIST_GRID` as-is. The row carries its own `-mx-2` bleed, so a second `-mx-2` stacks into 16px. The grid's 24px gap budgets the 16px bleed: narrowing it makes stretched hit areas overlap, so a gutter click opens the wrong card. Pass `flush` inside fixed-height scrollers or when a heading must align with section labels.
- Rows with a genuinely different shape stay bespoke: multi-line bodies (inbox tasks), tabular columns (invoices, credit usage), grids (secrets), member rows.
- Toggle rows title the `Switch` with emcn `<Label htmlFor>` (not a `<span>`), muted `text-caption` description below. Don't override `Label`'s size or color.
- Members render emcn `<Avatar size='xs' name src />`. Pass `aria-hidden` only when the name is visibly beside it. Never give a person a `getUserColor` hash: per-person colors belong to live collaboration, where they match that person's cursor.
- When migrating a page onto these primitives, change no business logic, handlers, or conditional rendering, except where the primitive makes a gate structural (`onClick={can ? … : undefined}` + `navigable={can}`).

## Shared primitives

Don't re-roll these: `SettingsSection` (label, divider, body), `SettingsField` (read-only label/value), `SettingsEmptyState` (empty, no results, loading, failed reads; `fill` or `inline`), `RowActionsMenu`, and `RESOURCE_TILE_*` from `app/workspace/[workspaceId]/components/resource-tile` for tiles the row doesn't draw.

`SettingsQueryErrorState` is for an initial read failure. On a background failure keep cached content, mounted editors, and unsaved drafts, and show an inline status.

## Save, Discard, and unsaved changes

- Editable surfaces never hand-roll Save/Discard buttons, `beforeunload`, or an "Unsaved changes" modal. Use `saveDiscardActions(config)` for `SettingsPanel` actions, or `<SaveDiscardChips>` for `ReactNode` headers. Save always renders (disabled until there's something to save), so a create form always shows how to commit it; Discard appears only when dirty. Create flows pass `creating` so the Create/Creating... pair can't drift; `saveLabel`/`savingLabel` are only for bespoke wording (SSO's `Update`).
- Register every full-page draft, inline creation forms included, with `useSettingsUnsavedGuard({ isDirty, navigationBlocked, onDiscard })`. Derive dirty locally; fetched defaults stay clean.
- `onDiscard` resets the draft. The root `SettingsNavigationGuard` owns the dialog, link interception, Back/Forward, and refresh protection: no per-page dialog or history listener. Skill create/detail pages keep their legacy `useUnsavedChangesGuard` until migrated.
- Detail back controls call `guard.guardBack(closeFn)`. Other destructive view transitions (switching an editor's direction or environment) call `requestLeave` before resetting the draft.
- `navigationBlocked` covers pending saves and uploads. Attempts aren't queued. Failed saves keep the draft; successful saves clear only committed values.
