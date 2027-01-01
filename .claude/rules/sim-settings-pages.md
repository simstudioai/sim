---
description: Settings page layout and SettingsPanel design-system compliance
paths:
  - "apps/sim/app/workspace/*/settings/**"
  - "apps/sim/app/o/*/settings/**"
  - "apps/sim/app/account/settings/**"
  - "apps/sim/app/selfhost/settings/**"
  - "apps/sim/app/workspace/*/{integrations,skills,upgrade}/**"
  - "apps/sim/app/workspace/*/components/credential-detail/**"
  - "apps/sim/components/details-header/**"
  - "apps/sim/components/{settings,permissions}/**"
  - "apps/sim/ee/**/components/**"
---

# Settings Pages

Every settings plane (workspace, organization, account, self-host) shares one shell. `settings/[section]/layout.tsx` owns the chrome through `SettingsHeaderShell` (the account and self-host planes through `StandaloneSettingsShell`), and it stays mounted across section navigation. A section renders through **`SettingsPanel`** (`@/components/settings/settings-panel`), which hands the shell its header data and renders only the body. Sections supply data, never chrome.

The shell owns, so a page never hand-rolls:

- the 48px top bar (`PAGE_HEADER_BAR` from `@/components/page-header-bar`) with a bottom divider, holding only the `Settings / Page` breadcrumb, or `Back` on a detail sub-view;
- the scroll region and the 700px column (`SETTINGS_COLUMN_CLASS` with `SETTINGS_FRAME_ATTRIBUTE`, from `@/components/settings/settings-frame`), 32px under the bar, 24px between the title, the search and each section;
- the title row: `<h1 className={pageHeadingClassName}>` (24/32, the same on a detail sub-view) with the page's actions on its right; on a phone a top-level page's heading is screen-reader only, since the top bar names the page;
- the page search: a 240px field with any filter or sort after it, each quiet (`ChipDropdown variant='ghost'`, `DateRangeFilter variant='ghost'`, the bare sort chip).

Page copy follows `sim-ui-copy.md`: no page description, no section heading that repeats the page title, and a row description only when it informs.

## Page shape

```tsx
return (
  <>
    <SettingsPanel
      actions={[{ label: 'New API key', icon: Plus, onSelect: onCreate }]}
      search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search API keys…' }}
    >
      {/* body only: sections, lists, forms */}
    </SettingsPanel>
    <SomeModal … />
  </>
)
```

`SettingsPanel` props:

- `actions?: SettingsAction[]`, data only: `MenuAction`'s `label`, `disabled`, `disabledReason` plus `{ id?, icon, variant?: 'primary', destructive?, onSelect, onPrefetch? }`. `icon` is required (the verb's mark, below), except on Save and Discard (`id: 'save' | 'discard'`), which stay text-only. Build a shared verb through the `…/components/row-actions` builders (`deleteAction(fn, { label: 'Remove' })`, `editAction`, `openLinkAction`). Every action renders as a quiet `Chip`; `variant` and `destructive` rank it and never paint a fill, and a `destructive` action turns red only on hover. Never pass JSX or `className`. Conditional actions are array spreads (`...(canManage ? [{…}] : [])`). A disabled action explains itself with `disabledReason`. A label that flips while pending (`Delete` → `Deleting…`) needs a stable `id`, or the chip remounts.
- `back?: { onSelect }`: the top bar's `Back` on a detail sub-view. It always reads `Back`.
- `title?` / `meta?`: accepted only with `back`. `title` is the record's name; `meta` is a data line only (an email, a provider, an owner and date), never prose or a repeat of the body. A top-level page's title comes from navigation and never changes after first paint.
- `search?: { value, onChange, placeholder?, disabled?, trailing? }`: the page search. Pass `setSearchTerm` straight to `onChange`; a filter or sort for that line goes in `trailing`.
- `tabs?`: the page's view `ChipTabs`, rendered under the title and above the search.
- `scrollContainerRef?`: the scroll region, for programmatic scrolling.

## Adding a page

1. In `apps/sim/components/settings/navigation.ts`, add the id to `UnifiedSettingsSection` and a `SETTINGS_SECTION_REGISTRY` entry with `label`, `icon` and `unified: { id, group, order }`, plus gating flags (`requiresHosted`, `requiresEnterprise`, …). `group` is the sidebar group: `account` (titled Personal), `workspace`, `tools`, `enterprise`, `organization` or `platform`; an `organization` section lives in the organization's own settings (give it `organizationSection`), and the workspace sidebar links there through one "Organization settings" row. Both sidebars render through the one `components/settings/settings-sidebar.tsx`; the workspace file only decides which sections a viewer sees. Add `planes` only when the section also exists on a standalone plane.
2. Register the module in `SECTION_MODULES` (`settings/section-warmers.ts`) and add its case to the `effectiveSection` switch in `settings/[section]/settings.tsx`.
3. Build the body inside `SettingsPanel`.
4. Extract client-safe React Query options only when a second consumer or a server boundary needs them; intent warmers reuse those exact options, warm only authorized destinations, and keep `check:tool-registry-boundary` green.

## The frame

Paper's settings design (Platform: Core "Settings / Preferences", "Settings Section / 700px") is the source.

- **Controls** are 32px: the column sets `--chip-height`, so never size a chip, dropdown or input by hand.
- **Column**: 700px; no page widens it. A wide table or chart scrolls inside its card (`overflow-x-auto`); a grid drops to two columns or stacks.
- **Section**: a 16px medium title 12px above one card (1px `--border`, 12px corners, `--surface-2`). Sections stand 24px apart. No count in the title, no divider under it. From `md` the card pulls out past the column by its line and side inset (`md:-mx-5.25`), so its text sits on the title's line; on a phone, with no room to pull out, the card stays on the column and the header insets by the same 21px on both sides, so the title and its actions sit on the card text (`sim-styling.md` → "Optical alignment").
- **`SettingsSection` card**: 16px top and bottom, 20px sides; each direct child is one row, 24px from the next, with no dividers. A field group (label, control, hint) is one child: wrap it in a `div`.
- **`SettingsList` card**: 8px top and bottom, 12px sides, so row text lands 20px in, level with a settings row's label.
- **One card per section**: never a border, tinted box or second card inside a card, and never a `SettingsList` inside a `SettingsSection` (make them siblings).
- **No bleed offsets** (`-mx-2`, `px-2`, `pl-2`) in a card, except the sanctioned ones, each pulling rows out by their own padding so their text sits on the card's text edge: a list of rows beside other content is a `<ul className={activityListClass}>` (emcn), a `CheckboxRow` under a field title takes `bleed`, and a grid of `CheckboxRow`s takes `-mx-2` on the grid, never on each row.
- **Flat outside the frame**: the card is CSS keyed on the frame attribute, so a portalled dialog or menu, a side panel, or a non-settings page renders `SettingsSection`/`SettingsList` flat. The classes live only in `settings-frame.ts`.
- **Page-level content** sits on the column, outside any card: `ChipTabs` (the panel's `tabs`, under the title), the search, a page-wide `EmptyLine`, and `SettingsListPagination` under its list's card.

Type follows `sim-styling.md` → "Type, spacing, radii, shadows"; on a settings page a `SettingsRow` description is 13px `text-control` muted, and the 16px section title belongs to the frame. Body chips rest quiet: `primary` only for a dialog footer's main action or a form's own submit.

## Rows and lists

- **A setting on one line** (a `Switch`, a select, a value) is a `SettingsRow` (`@/components/settings/settings-row`): `label`, `htmlFor` paired with the control's `id`, an optional `description` 4px under the label, the control 24px to the right (a select is 180px, `w-45`). The label column keeps at least 128px, so a short control (a chip, a value, a switch) stays on the label's line at any width; in a section under 416px a select fills the row under its label. A row is at least 40px tall (42px with a description), 24px from the next. Never an ⓘ tooltip holding what a description should say; an on/off setting is a `Switch`, never an On/Off `ChipSwitch`.
- **A list of records** (keys, members, servers, groups, requests) is a `SettingsList` (`@/components/settings/settings-list`: `title`, `empty`, `actions` as quiet chips, `status` for a read failure in place of the rows (outside the card), `layout='columns'`) of emcn `ActivityRow`s at the default density. Actions follow `sim-styling.md` → "Row actions"; a read-only row passes `<SettingsRowActions subject={…} actions={…} />` (`@/components/settings/settings-row-actions`) as its `actions`.
- **A person row** is `MemberRow` (`…/components/member-row`); its avatar is `sim-styling.md` → The sanctioned forms (Person).
- **A row of fields** (the secrets editor, a headers editor) is a key/value grid: the name 240px in mono, the value filling the rest, one `RowActionsMenu` slot per row.
- A link that leaves settings for a heavy page (a workspace, a chat) does not prefetch: `ChipLink prefetch={false}`, or `render={<Link href={…} prefetch={false} />}` on an `ActivityRow`.
- A genuine data table with column headers stays a table.

```tsx
<SettingsList title='Personal' empty='No API keys yet'>
  {keys.map((key) => (
    <ActivityRow
      key={key.id}
      readOnly
      title={key.name}
      detail={key.displayKey}
      textMetadata={formatLastUsed(key)}
      actions={
        <SettingsRowActions
          subject={key.name}
          actions={[{ label: 'Delete', icon: Trash, destructive: true, onSelect: () => confirmDelete(key) }]}
        />
      }
    />
  ))}
</SettingsList>
```

## Shared primitives

- **`SettingsSection`** (`@/components/settings/settings-section`): `label`, with `actions` on the header's right (the same name as `SettingsList`), over the card.
- **`SettingsField`** (`@/components/settings/settings-field`): a stacked field, the label over its control or read-only value with a `hint` or `error` under it. Pair `htmlFor` with the control's `id`; `breakAll` for a long URL or key. Never hand-roll a label over a field.
- **Role**: `RoleSelect`, per `sim-styling.md` → The sanctioned forms (Role).
- **`ChipTabs`** switch a page's views (SSO, Recently deleted, Requests): pass them as `SettingsPanel`'s `tabs`, which renders them under the title and above the search.
- **Loading**: until its first read settles, a page body, section or list renders nothing, its title included. No skeletons, no `Loading…` lines (a whole-page gate such as the access check uses `LoadingStatus`).
- **Header while loading or failed**: the header is stable from first paint, like a resource page's. The page search stays, and a create action (`New …`, `Add …`, `Invite`) shows from the start. It is disabled, with a `disabledReason` (`Keys haven't loaded`), only while the data the create itself needs is loading or after that read failed (the names a duplicate check compares against, the options it picks from); a create that needs nothing from the list stays enabled. Any other action that needs a read stays the same way, disabled with a `disabledReason` (`Members haven't loaded`) until it lands. A command the viewer's role can never use (Save, Revoke, Cancel, Manage, View usage) is left out, never shown disabled; `disabledReason` is for state (loading, nothing left to add, locked), not role; settings save over HTTP, so nothing here pauses offline (`sim-styling.md` → Row actions → Read-only). A page whose read decides whether it is gated at all (custom blocks, sandboxes) keeps a bare header until it lands.
- **Empty**: a list's `empty` line; a page-wide one is emcn `EmptyLine`.
- **Plan gate**: a page or section the plan does not include is one `SettingsUpgradeNotice` row (`…/components/settings-upgrade-notice`: `title` such as `Single sign-on requires an Enterprise plan`, `canUpgrade` for the Max upgrade), in a `Plan` section when it gates the whole page. Never a bare `EmptyLine` or locked fields, except a switch an organization must still be able to turn off (the two-factor requirement).
- **`QueryLoadError`** (`@/components/resource-states`: `query`, `fallback`, `inline`) renders `ResourceLoadError` for a failed read and retries by refetching it: a notification in the shell, a band in a dialog. Pass the query itself (a React Query result fits as `{ error, isFetching, refetch }`); a failure that is not one query's read (a combined error, a custom retry) uses `ResourceLoadError` with `getUserFacingErrorMessage`. Render it whenever the read failed, and never with the list's `empty` line. Read the data through `readableData(query)` (`@/lib/api/client/errors`), which returns `undefined` only when `isBlockingQueryError(query)` (nothing loaded, or the server refused with 401/403/404); use `isBlockingQueryError` itself only where the branch needs the boolean, and never React Query's `isLoadingError`, which misses a refused refetch over cached data (`check:react-query` `loading-error-flag`). Through any other background failure keep cached content, mounted editors and drafts.
- **`SettingsListPagination`** (`@/components/settings/settings-list-pagination`): loads the next page as the list's end scrolls near, on a spinner, with the error and `Try again` on failure (a focus-only `Load more` keeps it keyboard-reachable). Pass the infinite query's `hasNextPage`, `isFetchingNextPage`, `isFetchNextPageError`, `error`, `fetchNextPage` and a `fallback`.

## Header actions

Actions read quietest first, destructive last: `[secondary] → Discard → Save → Delete`. `orderHeaderActions()` ranks them (secondary → `id:'discard'` → `variant:'primary'` → `destructive`) in `SettingsHeaderShell`, `SettingsActionChips`, `Resource.Header` `trailActions` and `Resource.Options` `actions`, so array order does not matter. The bar and action cluster come from `PAGE_HEADER_BAR` and `HEADER_ACTION_CLUSTER`; never re-derive them.

**Delete** a resource from its detail header with `deleteAction(onSelect)` (`id: 'delete'`, `Trash`, `destructive`) behind a `ChipConfirmModal`. Any other verb that ends the record or the viewer's place in it (`Disconnect`, `Leave organization`, `Sign out all members`) is `destructive: true` with its own mark and stable `id`. An action whose label flips with state (`checking ? 'Checking…' : 'Verify'`) sets an `id` too: lists key actions by `id ?? label`, so a flipping label remounts the row and drops its focus (`check:source-conventions` `stable-action-id`). A list row does not carry Delete when the resource has a detail page.

## Save, Discard and the unsaved-changes guard

Every editable settings surface uses this one stack; never hand-roll a Save chip, a `beforeunload`, or an unsaved-changes dialog.

- **`saveDiscardActions(config)`** (`@/components/settings/save-discard-actions`) returns Discard + Save as `SettingsAction[]`. Save always renders, disabled until there is something to save; Discard appears only when dirty. Config: `dirty`, `saving`, `onSave`, `onDiscard`, `saveDisabled?`, `saveDisabledReason?`, `creating?` (the Create / Creating… pair).
- A details page outside settings (a skill, a connected credential) spreads `saveDiscardActions` into its `DetailsHeader` subject's `actions` beside its other commands; the header orders them (`sim-styling.md` → Details page).
- **`useSettingsUnsavedGuard({ isDirty, navigationBlocked, onDiscard })`** (`@/components/settings/use-settings-unsaved-guard`) registers a draft with the root `SettingsNavigationGuard`, which owns the discard dialog, link interception, browser Back/Forward and refresh protection. Call it unconditionally, before any early return. `onDiscard` resets the draft; `navigationBlocked` covers pending saves and uploads.
- A detail's Back calls `guard.guardBack(close)`; any other transition that drops a draft (switching an editor's environment) calls `requestLeave` (`useSettingsDirtyStore`) first.

## Detail sub-views

A detail reached from a list row (an MCP server, a permission group, a retention policy) renders through `SettingsPanel` with `back`, `title` and its own `actions`. The open record lives in the URL through **`useSettingsSubview({ idParam, createParam? })`** (`@/components/settings/use-settings-subview`), never in `useState`:

- `open(id)` pushes a history entry; `create()` opens the create flow; `showCreated(id)` swaps the form for the record it made without a second entry.
- `close()` steps back through history when the previous entry is the list, otherwise replaces, so the list is never in history twice and Back from the list leaves the page.
- Its keys are constants in the feature's `search-params.ts` (`{ key: 'custom-tool-id' }`), never inline literals (`check:source-conventions` `subview-key-literal`); a new key is kebab-case (`create-tool`), and an existing key keeps its spelling so old links still open.
- Open the detail only when `id` names a loaded record; while the list's first read is pending and `id` or `creating` is set, render nothing.
- Back calls `close`, through `guard.guardBack` when the detail has a draft.

A route-based detail (the secret detail `settings/secrets/[credentialId]`, credit usage, usage events, a member, a source, a provider or workspace people) lives outside `[section]` and renders through the same header. Its Back, and its `loading.tsx`'s, is `leaveToSettingsPage(router, listHref)` (`@/components/settings/use-settings-browser-navigation`): it prompts for unsaved changes, then steps back when the list is the entry behind, and otherwise replaces, so the list never stacks twice and browser Back from the list never returns to the detail. Never `router.push` the list.

## Audit checklist

- [ ] The return is a `SettingsPanel` (with modal siblings in a fragment): no hand-rolled shell, header, title block, scroll region or column.
- [ ] Header chips are `actions` data; the search is the `search` prop, any filter or sort in `search.trailing`.
- [ ] Copy follows `sim-ui-copy.md`: no page description, no heading that repeats the title, row descriptions and hints only when they inform.
- [ ] Every section is one card; every label-and-control line a `SettingsRow`; every list a `SettingsList` of `ActivityRow`s whose actions follow "Row actions".
- [ ] First load renders nothing; empty is one `empty` line; a read failure is `QueryLoadError`; pagination is `SettingsListPagination`.
- [ ] Create actions and the search show from first paint; a create is disabled with a `disabledReason` only while the data it needs hasn't loaded.
- [ ] A command the viewer's role can never use is hidden, not disabled.
- [ ] Editable state goes through `saveDiscardActions()` and `useSettingsUnsavedGuard`.
- [ ] A detail's open record is in the URL through `useSettingsSubview`.
- [ ] Delete is a `deleteAction()` header action behind `ChipConfirmModal`.
- [ ] The local gate in the root `CLAUDE.md` passes, `check:deleted-styles` included.
