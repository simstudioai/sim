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

Workspace and organization `settings/[section]/layout.tsx` own page chrome via
`SettingsHeaderShell` — a fixed header bar (a left back chip + right-aligned
action chips), a scroll region, and the centered **700px settings column** led
by a **title + description from navigation metadata**. The chrome stays mounted
across section navigation. Its routed title and description are available before
the section body resolves. Each section renders through the **`SettingsPanel`**
registrar
(`@/components/settings/settings-panel`), which feeds
the shell its header data and renders only the section body. Sections supply
**data**, never chrome.

Do NOT hand-roll any of these in a settings page — they are owned by the layout
shell (fed through `SettingsPanel`):

- `<div className='flex h-full flex-col bg-[var(--bg)]'>` shell
- the header bar — compose `PAGE_HEADER_BAR` (`@/components/page-header-bar`); never rewrite its padding
- the scroll container (`min-h-0 flex-1 overflow-y-auto px-4 md:px-page-inline [scrollbar-gutter:stable_both-edges]`)
- the content column, `SETTINGS_COLUMN_CLASS` from `@/components/settings/settings-frame`
  (700px, `max-w-175`, 32px under the header bar, 24px between the title block, the search and
  each section), worn with `SETTINGS_FRAME_ATTRIBUTE` (`data-settings-frame`)
- a title block, 8px apart (`gap-2`): `<h1 className='font-medium text-2xl tracking-[-0.02em] text-[var(--text-primary)]'>` (24/32; a detail sub-view with `back` drops to `font-medium text-lg`) + `<p className='text-small leading-5 text-[var(--text-muted)]'>` (13px)
- the page-level search input

## Canonical page shape

```tsx
import { SettingsPanel } from '@/components/settings/settings-panel'

return (
  <SettingsPanel
    actions={[{ text: 'Create', icon: Plus, variant: 'primary', onSelect: onCreate }]}
    search={{ value: searchTerm, onChange: setSearchTerm, placeholder: 'Search …' }}
  >
    {/* body only — sections, lists, forms */}
  </SettingsPanel>
)
```

When the page has modal/dialog siblings, wrap them with the panel in a fragment:

```tsx
return (
  <>
    <SettingsPanel actions={…}>{body}</SettingsPanel>
    <SomeModal … />
  </>
)
```

## `SettingsPanel` props

- `actions?: SettingsAction[]` — right-aligned header chips, **data only**:
  `{ id?, text, textTone?: 'error', icon?, variant?: 'primary'|'destructive', active?,
  onSelect, onPrefetch?, disabled?, tooltip? }`.
  The shell renders each as a quiet default `Chip` — `variant` ranks the action
  (below) but never paints a fill, and `destructive` / `textTone: 'error'` rest
  like any other chip and turn red only on hover. Never pass JSX, a `<div>`, or `className`
  (the locked contract: it's structurally impossible to vibe-code a padding
  change). Multiple/conditional actions are a plain array
  (`[...(canManage ? [{…}] : []), …]`). Labels are **sentence case** (`Add override`,
  not `Add Override`). A disabled action that needs to explain itself sets
  `tooltip` (the shell renders the hover tooltip, disabled chip included). An action
  that wants to warm a route on hover sets `onPrefetch`; the shell wires it. A label
  that flips while pending (`Delete` → `Deleting…`) sets a stable `id`, or the chip
  remounts mid-action. Save/Discard pairs come from the `saveDiscardActions()`
  helper (spread it into `actions`).
- `back?: SettingsBackAction` (`{ text, icon?, onSelect }`) — left-aligned back
  chip for a **detail sub-view** (e.g. a selected MCP server, a permission group,
  a retention policy). Detail sub-views render through `SettingsPanel` like list
  pages — they do NOT hand-roll their own shell.
- `docsLink?: string` — renders the header's `Docs` `ChipLink`. Only the pages
  whose platform counterpart keeps one set it (SSO and its tabs, Search MCP, an
  integration's provider and source details); never add a Docs link to another page.
- `search?: { value; onChange: (value: string) => void; placeholder?; disabled? }` —
  renders the canonical search field directly below the title. Pass `setSearchTerm`
  straight to `onChange`. A sort or filter control that belongs on the search's line
  goes in `search.trailing` (a node the panel renders into the header beside the
  input); never hand-roll a search row in the body.
- `title?` / `description?` — overrides for the nav-driven defaults, accepted only
  together with `back` (the props type rejects them otherwise): a detail sub-view's heading.
  A top-level page's header identity must remain stable while its data loads:
  never replace navigation metadata with client-fetched copy after first paint.
  Put data-dependent context in the page body instead.
- `scrollContainerRef?: React.Ref<HTMLDivElement>` — forwards a ref to the scroll
  region (e.g. programmatic scroll-to-bottom).

## Title + description live in navigation metadata

`apps/sim/components/settings/navigation.ts` is the single source of truth (the
`settings/navigation.ts` in the route tree is only a re-export shim). Each `SETTINGS_SECTION_REGISTRY` entry's one-line description is
`unified.description` (a plane projection's `planes.<plane>.description` overrides it where that
plane's scope differs), or, for a section that exists only on a standalone plane, its
`planes.<plane>.description`; `SettingsPanel`
resolves both via `getSettingsSectionMeta(plane, section)` and the
`SettingsSectionProvider` the settings shell wraps around the active section.

Adding a new settings page:

1. Add the section id to the `UnifiedSettingsSection` union + a `SETTINGS_SECTION_REGISTRY`
   entry (with `label` **and** its description, as described above) in `components/settings/navigation.ts`. Keep descriptions verb-first, one line,
   ~40–55 chars, in the product voice (see `.claude/rules/constitution.md`).
2. Register its module in `SECTION_MODULES` (`settings/section-warmers.ts`) and render it
   inside the shell's `effectiveSection` switch in `settings/[section]/settings.tsx`.
3. Build the component body inside `<SettingsPanel>` — no shell, no title block.
4. When a real second consumer or server boundary needs it, extract client-safe React Query options;
   otherwise keep them with the hook. Approved intent warmers reuse those exact options and must keep
   `check-tool-registry-boundary` green. Warm only authorized destinations, preserve the current
   section during the transition, and follow `sim-react-performance.md` recovery rules; never render
   temporary default data that will be replaced after load.

## The frame: a 700px column, sections in bordered cards

Paper's settings design (Platform: Core "Settings / Preferences" and the design system's
"Settings Section / 700px") is the source. Every settings plane (workspace, organization,
account, self-host) and the settings secret detail (`CredentialDetailLayout settings`) share it:

- **Column**: 700px. No page widens it; a wide table or chart scrolls horizontally inside its
  card (`overflow-x-auto`), and a grid drops to two columns or stacks.
- **Section**: a title (16px medium, body ink, `text-md leading-6`) 12px above a **card**: 1px
  `--border` line, 12px corners, `--surface-2` fill. Sections stand 24px apart. No count in the
  title, no divider under it.
- **Card body of a `SettingsSection`**: 16px top and bottom, 20px sides; **each direct child is
  one row, 24px from the next**. So a field group (label, control, hint) is ONE child: wrap it
  in a `div` with its own small gap. Rows have no dividers between them.
- **Card body of a `SettingsList`**: 8px top and bottom, 12px sides, because each `ActivityRow`
  carries its own 8px: row text lands 20px in, level with a settings row's label, and the hover
  fill sits 12px inside the card's edge. The `empty` line is one muted line in the card.
- **One card per section.** Never draw a border, tinted box or second card inside a section's
  card, and never nest a `SettingsList` inside a `SettingsSection`: make them siblings.
- **No bleed offsets.** The old flat layout let rows bleed 8px past the column and pushed
  headers and text 8px in (`-mx-2`, `px-2`, `pl-2`, `pl-0.5`) to match. In the card, content
  aligns to the card's inset: never add those offsets.
- **Flat outside the frame.** The switch is CSS (`in-data-[settings-frame]:`), so a dialog or
  menu a settings page portals out of the column, a side panel, or any non-settings page using
  `SettingsSection`/`SettingsList` renders them flat (a muted 14px header 8px above the rows).
  Never re-derive the card per page: the classes live only in `settings-frame.ts`.
- **Page-level content** sits on the column, outside any card: the search, `ChipTabs` (the
  body's first child), a `SettingsEmptyState` / `SettingsQueryErrorState` for the whole page,
  and `SettingsListPagination` under its list's card.
- **Structural calls that override Paper**: no trailing chevrons on rows, one muted line for an
  empty list (no centred illustrated state, no button), no skeletons, no counts.

## Text-scale tokens (no literal pixel sizes)

Settings pages never use a literal `text-[Npx]` class — always a named token from
the scale in `sim-styling.md` ("Type, spacing, radii, shadows"). Find stragglers with
`rg 'text-\[1[0-8]px\]' apps/sim/app/workspace apps/sim/ee`.

Settings text has these sizes: 14px (`text-sm`) for labels, values, row titles and
body copy; 13px (`text-small leading-[18px]`, muted) for a `SettingsRow` description and the
page description; 12px (`text-caption`, muted) for hints and errors under a field and a list
row's detail; 16px medium (`text-md`) only for a section title, which the frame owns. Never
`text-base` in a settings page, and never restate the section title or row description sizes
by hand.
Labels and values take body ink (`--text-primary`); muted ink is for secondary
lines only. Chips in a page body rest quiet (no `variant`): `primary` is for a
dialog footer's main action or a form's own submit, and a destructive body chip
turns red only on hover.

The two-line list row (title over a muted subtitle — a name + email, a tool name
+ description, a server name + status) is **not something you build**: it is an
emcn `ActivityRow` in a `SettingsList`, which owns the pairing
(`text-[var(--text-primary)] text-sm` over `text-[var(--text-muted)] text-caption leading-[18px]`, 2px apart).
See "Lists: one row pattern" below.

A setting on one line (a `Switch`, a select, a chip or a value beside its title) is a
**`SettingsRow`** (`…/components/settings-field`): the emcn `Label` title, an optional
muted 13px `description` 4px under it, the control 24px to the right (a select is 180px,
`w-45`, as Paper's), an optional `accessory` beside it (an info tooltip), and
the control on the right. An on/off setting is a `Switch` here, never an On/Off `ChipSwitch`. Never hand-roll the `flex items-center justify-between` row.
Pair `htmlFor` with the control's `id`:

```tsx
<SettingsRow label='Enable thing' htmlFor='my-toggle' description='One-line description.'>
  <Switch id='my-toggle' checked={enabled} onCheckedChange={onToggle} />
</SettingsRow>
```

`--text-primary`/`--text-secondary` and `--text-body`/`--text-muted` are both real,
independently-defined tokens (not interchangeable — they resolve to different
colors) and both see legitimate use across settings pages; this rule only pins
down the **row title/subtitle** shape above, not every text element on every page.

## Lists: one row pattern

Every list of records on a settings page (keys, members, workspaces, integrations,
servers, groups, requests, …) is built the same way, from the platform's `Section`
and `ActivityRow` (`@sim/emcn`). Never hand-roll a row, an arrow, or a per-row menu.

- **The list** is a **`SettingsList`** (`…/components/settings-list`): `title` (the
  muted header), `empty` (the one muted line shown where the first row would be,
  e.g. `No API keys yet`), optional `actions` (list-wide actions as quiet `Chip`s on
  the header line, e.g. `Add integration`), optional `status` (a notice in place of the
  rows, such as a `SettingsQueryErrorState`, keeping the title and actions), optional
  `layout='columns'` for a two-up grid. On a settings page its rows sit in the section's
  card (see "The frame"). A list header never carries a `⋯` menu.
- **A row that opens a record** (a detail page, sheet or modal) is a selectable
  `ActivityRow` (`href`, `onOpen`, or `render` for a guarded link): the whole row is
  the target, with the hover fill and a focus ring. No trailing arrow, no `⋯`, no
  buttons: the record's actions live on its detail page header.
- **A row with no detail** is `readOnly`: right-side text and a status tag go in
  `textMetadata`, its actions are visible quiet `Chip`s in `actions`, ordered most
  destructive on the left to friendliest on the right. A destructive button is a
  default chip with `DESTRUCTIVE_HOVER_CLASS` (red only on hover) and always opens
  the confirm dialog. Only a row with more than three actions uses a
  `RowActionsMenu`, and then every row of that list puts all its actions in one.
- A link that leaves settings for a heavy page (a workspace, a chat) does not
  prefetch: a `ChipLink` takes `prefetch={false}`, and a selectable `ActivityRow`
  uses `render={<Link href={…} prefetch={false} />}` rather than `href`.
- A row of fields with trailing buttons (the secrets editor) folds its buttons into
  a `RowActionsMenu` below `md`, so the fields keep their width.
- An action that only some rows have (a `Configure` on one row) lives on that
  row's detail, or appears as the same read-only button on every row that has it.
- Rows take `density='comfortable'`, a 16px `leading` mark (no 36px tile), the
  title over a muted `detail` 2px apart.
- Settings (a switch, a select, a field) are not lists: they stay in
  `SettingsSection`. A genuine data table with column headers stays a table.

```tsx
<SettingsList
  title='Personal'
  empty='No personal API keys yet'
  actions={<Chip leftIcon={Plus} onClick={onCreate}>Create</Chip>}
>
  {keys.map((key) => (
    <ActivityRow
      key={key.id}
      readOnly
      density='comfortable'
      title={key.name}
      detail={key.displayKey}
      textMetadata={formatLastUsed(key)}
      actions={
        <>
          <Chip onClick={() => confirmDelete(key)} className={DESTRUCTIVE_HOVER_CLASS}>
            Delete
          </Chip>
          <Chip onClick={() => copyName(key)}>Copy name</Chip>
        </>
      }
    />
  ))}
</SettingsList>
```

`SettingsResourceRow` (`…/components/settings-resource-row`) remains for the
galleries outside settings (skills, integrations, knowledge), for a credential
detail heading, and for a single setting row that is not part of a list of
records; settings lists do not use it.

## Other shared settings primitives (do not re-roll these)

- **`SettingsSection`** (`…/components/settings-section/settings-section` — this
  directory has no barrel) — the section title (the same header a `SettingsList` uses,
  quiet actions on its right) over the card that holds its rows (see "The frame"); flat
  outside the frame. Also carries `headerAccessory` and `action` slots. Never re-derive the
  title, the card, or draw a `h-px` divider.
- **Loading**: while a page's first read is in flight its body renders nothing (the
  page header stays). A section or list waiting on its own read renders nothing either,
  not even its `SettingsSection` label or `SettingsList` title. No skeletons, no
  `Loading…` lines, and no "(3)" counts in a section header.
- **Views**: a page with several views (SSO, Recently deleted, Requests, Credential
  groups) switches them with emcn `ChipTabs` as the body's first child, never a
  `ChipSwitch` or hand-rolled tabs.
- **Roles**: `RoleSelect` (`…/team-management/components/role-controls`) is the one
  role control: a `ChipDropdown` when the viewer can change the role, otherwise a `gray`
  `Badge`, in the same fixed-width slot so rows line up.
- **Empty lines** read `No API keys yet`: one short sentence, no trailing period, no
  action (the list header holds it).
- **`SettingsListPagination`** (`…/components/settings-list-pagination`) — the one
  `Load more` under a paginated list, with its own retry. Pass the infinite query's
  `hasNextPage`, `isFetchingNextPage`, `isFetchNextPageError`, `error`, `fetchNextPage`
  and a `fallback` message. Never hand-roll Prev/Next or a load-more chip.
- **`SettingsField`** (`…/components/settings-field`) — a read-only label/value
  pair in a detail body: a 14px body-ink label 8px over the value (`breakAll` for a long
  URL or key). Pass the value as text and it
  renders the value paragraph itself; pass a node when the value needs its own
  presentation (a control, an icon beside the value, status styling).
- **`SettingsEmptyState`** (`…/components/settings-empty-state`) — the canonical
  status message for "no results" and loading gates: one muted 14px line on the
  column's edge (outside any card), never a centered box. An empty list uses its
  `SettingsList` `empty` line instead, which sits in the list's card.
  `variant='fill'` (default) takes the available height; `variant='inline'` is a
  30px line in flow. Never hand-roll its layout.
- **`SettingsQueryErrorState`** (same module; `error`, `fallback`, `isRetrying`,
  `onRetry`, `variant`) — renders the app's one `ResourceLoadError`: the reason in
  error ink on a 10% red tint, an accessible alert, and a quiet `Try again` chip. Show an initial failure when data
  is unavailable; preserve cached content, mounted editors, and unsaved drafts
  during background failures, using an inline status. Validation and mutation
  failures retain their error styling.
- **`RowActionsMenu`** (`…/components/row-actions-menu`) — the one `⋯` menu a
  read-only row uses when it has more than three actions (see "Lists"). Pass `label`
  (aria-label) and `actions: RowAction[]` (`{ label, onSelect, destructive?, disabled? }`).
  Conditional items become array spreads: `...(canManage ? [{…}] : [])`. Never
  hand-roll the `<DropdownMenu>` + `<MoreHorizontal>` trigger per page.
- **`ResourceTile`** / **`RESOURCE_TILE_BASE`** + `RESOURCE_TILE_PLAIN`
  (`app/workspace/[workspaceId]/components/resource-tile` — note: *not* under
  `settings/`, unlike the other `…/` paths on this page) — the 36px tile chrome, for
  a detail heading only; a row's icon is always a bare 16px mark, never a tile. Use `ResourceTile` (the filled tile) for a glyph, and
  `RESOURCE_TILE_BASE` + `RESOURCE_TILE_PLAIN` for a brand logo or favicon.


**One member avatar.** Every member list, owner cell, and ranking renders emcn
`<Avatar size='xs' name={…} src={…} />` — a 14px photo, or the initial on the
neutral disc. Pass `aria-hidden` only when the member's name is visibly rendered
beside it; an email-only row (`MemberRow`) keeps the avatar labelled because it
carries the name. Never hand-roll an avatar or give a person a `getUserColor`
hash; per-person colors belong to live collaboration (presence, cursors), where
the color matches that person's cursor.

## Header action order

Every detail header reads left→right:

```
← Back        [secondary actions] → Delete → Discard → Save
```

You do not have to get the array order right — `orderHeaderActions()` ranks them
(secondary → `id:'delete'` → `id:'discard'` → `variant:'primary'`), order-stable
within each band, so spreading `saveDiscardActions()` first still renders Save
last. Three stacks apply it: `SettingsHeaderShell`, `SettingsActionChips`, and
`Resource.Header` — so tables, files, knowledge and logs get the same ordering
as settings.

Delete is placed by its **`id`**, not by position, which is why `id:'delete'` is
required rather than cosmetic: a page with no primary action still must not
leave a destructive chip in the slot a primary would occupy.

The bar geometry and the action cluster are both single-sourced in
`@/components/page-header-bar` — `PAGE_HEADER_BAR` (or `Resource.Header`'s
bordered variant) and `HEADER_ACTION_CLUSTER`. Never re-derive `h-[30px]`,
`gap-1`, or the lane padding per header. The settings shell and
`CredentialDetailLayout` tighten the cluster to `gap-0.5` (quiet buttons 2px
apart, as the platform's page actions).
Covered by `settings-header-order.test.ts` and `settings-header-shell.test.tsx`
— the latter pins that a reordered chip still routes to its own handler.

Two consequences worth knowing:

- **The primary action is always right-most** (it renders quiet, like every
  header chip), and it is not always Save — on a
  page with no save state it is whatever the primary action is (`Add workflows`,
  `Import`). Delete still precedes it.
- `CredentialDetailLayout` takes a `ReactNode`, so the chips you write directly
  are in your order — only what you route through `SettingsActionChips` /
  `SaveDiscardChips` is ranked. Put `<SaveDiscardChips>` last (skills, secrets,
  connected credentials already do).

## Deleting a resource

Delete lives in the **detail header**, as `{ id: 'delete', text: 'Delete',
onSelect: … }` behind a `ChipConfirmModal` — a **plain chip**, never
`textTone: 'error'`, and never unconfirmed. In a `SettingsPanel` header it is
action *data*, never a hand-rolled `<Chip>`; only `CredentialDetailLayout`
surfaces, which take a `ReactNode`, render one directly. Always set `id: 'delete'`; without a
stable id the chip remounts when the label flips to `Deleting…`.

`variant: 'destructive'` is reserved for actions that are destructive at
**scale** — `Delete all` passwords, `Clear all` browsing data, `Sign out all
members`. It renders like any header chip and turns red only on hover. Removing
the single resource you are already looking at is confirmed by the modal, so it
does not need the destructive variant.

A list row does not carry Delete when the resource has a detail page.

## Save / Discard + unsaved-changes guard

Any settings surface with editable state uses **one** shared stack — never
hand-roll a Save button, a Discard button, a `beforeunload`, or an "Unsaved
changes" modal:

- **`saveDiscardActions(config)`** (`@/components/settings/save-discard-actions`)
  — returns the canonical **Discard + Save** `SettingsAction[]`. **Save is always
  rendered** (ranked primary, so right-most; drawn quiet), disabled until there is something to save, so every
  editable surface announces its primary action in the same place and a create
  form is never a page with no visible way to commit it; **Discard appears only
  when dirty**. Spread it into a `SettingsPanel` `actions` array, beside any
  sibling actions (a detail view's Delete / Remove override). Config: `dirty`,
  `saving`, `onSave`, `onDiscard`, `saveDisabled?`, `saveTooltip?`, `creating?`,
  `saveLabel?`, `savingLabel?`. Create flows pass `creating` — the
  Create / Creating… labels come as a pair and can never drift apart.
  `saveLabel`/`savingLabel` are only for genuinely bespoke wording (SSO's
  `Update`); never hand-roll the pair to get a create label.
- **`<SaveDiscardChips {...config} />`** (same module) — the identical rule
  rendered as chips, for surfaces whose header takes a `ReactNode` instead of
  action data (`CredentialDetailLayout`: skills, secrets, connected credentials).
  Both stacks derive from the one function; never hand-roll a Save chip.

`CredentialDetailLayout` stays slot-driven for exactly two reasons: its back
control is a real `<ChipLink href>` (deep-linkable / middle-clickable, which
`SettingsBackAction`'s `onSelect` cannot express), and actions like
`SkillImportButton` own a hidden file input and their own pending state.
**Everything else in one of those headers should be `SettingsAction` data**
rendered through `<SettingsActionChips actions={…} />` from
`@/components/settings/settings-header` — that is the shared chip path, and it
is what keeps tone/icon/variant/tooltip handling from drifting between the two
shells. Reach for it before hand-rolling a `Chip`.
- **`useSettingsUnsavedGuard({ isDirty, navigationBlocked, onDiscard })`** from
  `@/components/settings/use-settings-unsaved-guard` registers one editor with the
  shared settings store. Register every full-page draft, including inline creation
  forms. Dirty computation stays local and derived; fetched defaults stay clean.
- **`onDiscard` resets the registered draft.** The root `SettingsNavigationGuard`
  owns the discard dialog, internal link interception, browser Back/Forward, and
  refresh protection for registered editors. Do not add a per-page dialog or
  history listener for an editor using this hook. Skill create/detail pages retain
  their existing `useUnsavedChangesGuard` and local dialog until they migrate to
  the shared registration.
- **Native history needs entry indexes.** The Navigation API supplies them for
  legacy entries. Without it, native traversal to an unindexed entry cannot be
  cancelled reliably; never guess a direction or rewrite the history stack.
- **History confirmation authorizes traversal before discarding.** Drafts are
  discarded only when the browser reports the confirmed traversal, so a no-op
  Back or Forward retains edits. Known cross-document traversal uses native unload
  protection. An unknown cross-document target on a classic History browser can
  require a second native confirmation after the shared dialog.
- **Detail back controls** call `guard.guardBack(closeFn)`. Other destructive view
  transitions, such as switching an editor's direction or environment, also use
  the shared `requestLeave` action before resetting their draft.
- **`navigationBlocked` covers pending saves and uploads.** The shared guard blocks
  navigation while requests are pending. Attempts are not queued; retry after they
  settle. Disable or preserve edits made during requests;
  failed saves retain drafts, and successful saves only clear committed values.
- **Call the hook unconditionally, before every early-return gate** (entitlement,
  loading, or empty-state return), so gated renders preserve hook order.

## Detail sub-views

A drill-down view reached from a list row (selected MCP server, workflow MCP
server, permission group, retention policy) renders through
`SettingsPanel` like a list page: pass `back={{ text, icon: ArrowLeft, onSelect }}`
for the left back chip, `title` (the entity name), and the header `actions`, then
render the body. Do NOT hand-roll a shell or header bar; a tab bar renders as the
first body child. Gate/early-return states (not-entitled, loading, upgrade
prompts) stay as-is.

The route-based credential detail (`settings/secrets/[credentialId]`) is the lone
exception — it lives outside `[section]` and keeps its own `CredentialDetailLayout`.

## Audit checklist

A settings page is design-system-clean when:

- [ ] Its main return is a `<SettingsPanel>` (or `<>…<SettingsPanel>…</>` with modal siblings) — no hand-rolled shell/header/scroll/column.
- [ ] It renders **no** hand-rolled `<h1>`/description title block — the title comes from nav metadata.
- [ ] Header chips are in `actions`; a standalone search is in the `search` prop, with any filter or sort in `search.trailing`.
- [ ] Every label-and-control line is a `SettingsRow`; a paginated list ends in `SettingsListPagination`; the first load renders nothing under the header.
- [ ] Its registry entry has an accurate, consistent-length `description`.
- [ ] Detail sub-views and entitlement/loading gates keep their own chrome (intentional).
- [ ] If it has editable state: Save/Discard go through `saveDiscardActions()`, dirty is wired via `useSettingsUnsavedGuard` (called before any early-return gate), and there is **no** hand-rolled Save button / `beforeunload` / "Unsaved changes" modal.
- [ ] No business logic, handlers, or conditional rendering changed by the migration — except where the row pattern makes a gate structural (a row the viewer cannot open becomes a `readOnly` row).
- [ ] No literal `text-[Npx]` classes — named scale tokens only (see "Text-scale tokens" above).
- [ ] Every list of records is a `SettingsList` of `ActivityRow`s: selectable rows have no arrow, `⋯` or buttons; read-only rows show their actions as quiet buttons (destructive left, red on hover, confirmed); a list header has quiet buttons, never a `⋯`; an empty list shows its one `empty` line.
- [ ] Labeled sections use `SettingsSection`; read-only fields use `SettingsField`; empty/loading messages use `SettingsEmptyState`; a read failure is `SettingsQueryErrorState`.
- [ ] Delete is a plain `id:'delete'` header action behind a `ChipConfirmModal`; `destructive` is reserved for bulk actions.
- [ ] The local gate in the root `CLAUDE.md` ("How your work is checked") passes.
