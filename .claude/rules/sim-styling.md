---
description: Tailwind CSS and styling conventions
paths:
  - "apps/sim/**/*.tsx"
  - "apps/sim/**/*.css"
  - "packages/workflow-renderer/**/*.tsx"
---

# Styling Rules

## The sanctioned forms

The style system is the tokens in `apps/sim/app/_styles/globals.css` and the components in `@sim/emcn`, plus the few app components below. Each need has exactly one form; reach for it, and fix a hand-rolled copy by moving it onto that form.

| Need | The one form |
|---|---|
| Action button | `Chip` / `ChipLink` (bare by default; `primary` only for a dialog's main action or a form's own submit). The button-like variants (`primary`, `destructive`, `border-shadow`) are the 32px button with a 13px label; a bare action beside one passes `size='md'`. `size='sm'` is the 24px small control; `iconOnly` (with `aria-label`) is a square icon chip; `edge='start'` lines a bare text chip's label up with the content edge (never a hand-written `-ml-2`) |
| Icon-only toolbar button | `Button variant='quiet'` (or `ghost` where the surface owns hover) at `size='icon'` (28px, round) or `size='icon-sm'` (24px, round); beside a `TabStrip` (a panel header's actions and new-tab button) it is `TabStripAction`, the same 28px quiet button |
| Label, status, tag | `Badge`: `gray` (default) for neutral metadata, a colour + `dot` for status, `mono` / `field` / `workflow` / `brand` for content tags. Two heights by kind, never a size prop: 22px status, 20px content tag |
| Select, filter, picker | `ChipDropdown` (`multiple`, `searchable`, `groups`, option `searchTerms`); `ChipCombobox` only for editable input, async options or a virtualized list. A list's filter whose options failed to load stays visible and disabled, its `ResourceFilterSection` given `unavailableReason` (`Couldn't load members`) |
| Checkbox list | emcn `CheckboxRow` (`id`, label as children, `trailing`): the 30px row whose label toggles the box |
| Date / time | `ChipDatePicker` / `ChipTimePicker` |
| Text field | `ChipInput`, `ChipTextarea`, `ChipCopyInput` (view-only); the browser's address is `ChipInput shape='pill'` (Paper's 32px round well in the quiet tint, 13px type) |
| Dialog / confirm | `ChipModal` + `ChipModalField`; `ChipConfirmModal` for every delete or remove |
| Action menu | emcn `MenuAction` data rendered by `MenuActionItems` inside `DropdownMenuContent width='menu'`: one order, destructive rows last behind one rule. Hand-written `DropdownMenuItem`s only where the data can't say it (a search field, per-account groups) |
| Context (right-click) menu | emcn `PositionedMenu` (`open`, `position`, `onClose`, `actions`): the anchor, placement, menu width and close focus; never a hand-rolled fixed `<div>` trigger. Pass `actions` as a function so a long list builds rows only on open. Record commands come from the builders in `…/components/row-actions` (`pinAction`, `openAction`, `copyLinkAction`, `copyIdAction`, `exportAction`, `shareAction`, `duplicateAction`, `renameAction`, `tagsAction`, `moveToAction`, `lockAction`, `toggleEnabledAction`, `deleteAction(…, { count })`), which fix each verb's label, mark and slot in the one order |
| Row actions | `SettingsRowActions` (`…/settings/components/row-actions-menu`) from `RowAction` data (a `MenuAction` that may be `primary`). See "Row actions" below |
| `⋯` menu | emcn `RowActionsMenu` (`label`, always `Actions for <row name>` so every row's trigger has its own name, `actions`); a menu it cannot express composes `RowActionsTrigger` with `DropdownMenuContent align='end' width='menu'`. An open record has no title menu (see the open record row) |
| Selection commands | `ResourceSelectionActions` (`…/components/resource/components/selection-actions`) passed to `Resource.Options` as `selection`: `N selected`, then the list's own `actions`, Download, Move to, and Delete with the destructive hover, as quiet labelled chips in their own group left of the filters and sort. It takes no room while nothing is selected, so the filters never move; never a floating bar |
| Status in a cell or details line | `StatusText` (`…/components/resource/components/status-text`) with a `tone`: `settled` (done either way, or waiting: muted), `active` (still moving: accent), `failed` (error ink); each list maps its states to a tone, never a `Badge` in a cell |
| Control bar on a narrow bar | `Resource.Options` wraps one way on every page: the search keeps Filter and Sort on its row; the page's actions, an aside and the selection's commands wrap to the rows below |
| Table row | `Resource.Table`: a row with a menu (`onRowContextMenu`) ends in a `⋯` on every row at every width, which opens the same menu as a right-click; a number column (size, count, tokens, cost, duration, length) is `align: 'end'`, set in tabular figures; a cell with no value stays blank (no `—`); a list leads with a checkbox lane only when it has selection commands (Download, Move, Delete), never for show; an empty list's line sits under the first column, past a selectable list's checkbox lane |
| Copy | emcn `CopyButton` (`value`, `label`): the round 24px icon button (`Button size='icon-sm'`), copy mark → check, a `label` → `Copied` tooltip for 1.5s; a field's trailing copy is this button (`ChipCopyInput`, `SecretReveal`, the password field); a worded copy action is a `Chip` with the same marks |
| On/off setting | `Switch`, in a `SettingsRow` on a settings page |
| Choice between a few values | `ChipSwitch` (one size) |
| In-page view switch (Home modes, Meetings, Logs, Integrations/Skills, settings views) | `ChipTabs` (`options`, `value`, `onChange`; `onChange` routes when each view is its own route): in `Resource.Header tabs` under the header on a resource page, `SettingsPanel`'s `tabs` (under the title, above the search) on a settings page, never in the action lane; a tabbed dialog (or panel) uses `ChipSwitch` |
| Role | `RoleSelect` (`…/team-management/components/role-select/role-select`): a `ChipDropdown` when the viewer can change it, otherwise a `gray` `Badge`, in the same fixed-width slot. The slot is start-aligned and the badge inset 2px, so its text starts where a dropdown's label does and a row's other action (`Resend invite`) sits right beside it |
| Person | emcn `Avatar`: `sm` (24px) as a settings person row's leading mark, `xs` (14px) in table and owner cells; a photo or the initial on the neutral disc. A per-person colour belongs only to live presence (cursors) |
| Markdown shown as text | `.sim-prose` (`app/_styles/prose.css`): alone the chat density (14/22), with `.sim-prose-document` the reading density (16/26) for documents, meeting notes and the changelog. Never Tailwind Typography `prose` classes (the plugin is gone) or per-element markdown styles |
| Code highlighting | `highlight` and `languages` from `@sim/emcn/prism` (off the barrel, so only code surfaces load the grammars) |
| Page heading | `pageHeadingClassName` (`@sim/emcn`): 24/32 medium, `tracking-title` |
| Side panel beside a list or grid (log details, a table's column, workflow and enrichment panels) | emcn `DetailsPanel`, `width` and `resize` from `useLogDetailsResize()` (`…/logs/hooks`): one persisted width for every details panel, never a fixed `w-[…]` aside |
| Resize handle between panes | emcn `PanelResizer`: a focusable vertical `separator` with `aria-valuenow`/`min`/`max`, arrow keys and Home/End through `onStep`, the drag from `onPointerDown` (`orientation='horizontal'` for stacked panes: Up/Down, `ns-resize`); the size comes from `stepPanelSize(key, current, { min, max, grows })` (`grows`: the arrow that enlarges the pane). Never a hand-built `role='separator'` div. Both sidebars' edge is `SidebarEdge` (`…/w/components/sidebar/components`), a `PanelResizer`. Exceptions, none of them a pane: the collapsed sidebar's pointer-only strip (the rail's Expand sidebar button is the keyboard path), a subflow node's corner grip (`packages/workflow-renderer`), a table column's width grip (`column-header-menu.tsx`), and the textarea grips in `long-input`, `messages-input` and `condition-input` |
| Panel header | 48px (Paper's panel header), from `RESOURCE_HEADER_CLASSES` (`…/resource-tabs/resource-tab-controls.ts`) |
| Overlay open | `useOverlayPresence()` (or `<OverlayPresence />`) inside a dialog, menu or popover's content; anything that autofocuses itself (a composer) checks `isOverlayOpen()` first |
| Loading | a page or view: `LoadingStatus` (`@/components/ui`; a spinner, its label for screen readers only), or a resource route's `ResourceChromeFallback` (`loadingLabel` names it); a section or list: nothing until its data arrives, except a section with a fixed place above others (Home's Recents), which keeps its header over a blank row so nothing below moves; a menu or picker: one unworded spinner row (`DropdownMenuStatus`, `MenuLoadingRow`, or the picker's `loading`), and on failure the reason over a `Retry` row; a pending control: emcn `Spinner` (14px ring in the current ink). No visible loading words; a placeholder stays as it is while its field is disabled |
| List of records | emcn `Section` + `ActivityRow`; on a settings page `SettingsList` (see `sim-settings-pages.md` → "Rows and lists"). Rules in "Row actions" below |
| Empty list | the list's `empty` line (`Section empty`, `SettingsList empty`, `Resource.Table emptyState`), all drawn by emcn's `EmptyLine`, which is also the line anywhere else (`inset='page'` on a resource page without a table); a search that matched nothing is `ResourceNoResults` (`noun`: one `No matching {noun}` line plus Clear) |
| View-level notice (an access gate) | `EmptyState` (`@/components/empty-state/empty-state`): a title and a muted line, left-aligned on the content edge; `inset` matches the gutter (`resource`, the default, on a resource page, `page` under a page title, `panel` in a side panel, `none` when the container pads) |
| Missing item (a detail page whose record is gone) | `ErrorShell` (`…/components/error`) as the whole page: `Table not found`, `Skill not found`; inside a panel or tab, `EmptyState` with the same title; inside a settings panel or dialog the same words as an `EmptyLine` (`Member not found`). Always `<Noun> not found`, never `no longer available`. Only on a 404 or a read that succeeded with no record (`isNotFoundRead` in `@/lib/api/client/errors`); any other failure is a Load failure. An unmatched path in a plane (`/workspace/<id>/…`, `/o/<id>/…`) renders that plane's `not-found.tsx` inside its shell through a `[...unmatched]` route |
| Load failure | `QueryLoadError` (`@/components/resource-states`: `query`, `fallback`) for one query's read, or the `ResourceLoadError` it wraps for any other failure, rendered whenever the read failed. Render the data through `readableData(query)` (`@/lib/api/client/errors`), never `query.data`: it stays on screen unless `isBlockingQueryError(query)` (nothing loaded, or a 401/403/404 refusal, so a revoked read clears the page). In an app shell (`LoadFailureNotices`) it raises one persistent notification per message with `Try again` and paints nothing, so its list shows no empty or no-results line either; in a dialog, outside a shell, or with `inline` (a load-more failure at a list's end) it paints the band: error ink on a 10% error tint, `Try again` on the right. Pass `isRetrying` (the query's `isFetching`): a background refetch or poll that fails again keeps the same notice up, and a `Try again` that fails raises it again |
| Pagination | loads the next page on scroll (`useLoadMoreSentinel`; the scroller carries `data-scroll-region`), a spinner while it loads, the error with `Try again` on failure: `Resource.Table`'s `onLoadMore`, or `SettingsListPagination`. One exception, kept on purpose: a knowledge base's documents and a document's chunks page by number (`?page=` in the URL) |
| Settings page | `SettingsPanel` (header `search`, with `search.trailing` for a filter or sort), `SettingsSection`, `SettingsRow`, `SettingsField` |
| Workspace resource or organization page | `Resource` with `Resource.Header` and `Resource.Table` (`…/components/resource/resource`). The header holds only where you are (a root page's title, or the trail) and the record's own commands; the page's make/add actions (New table, New folder, Upload, Run all, Record) are `Resource.Options` `actions`, at the control bar's end after Filter, Sort and Export, the main action last, on a root list too. A page without a table puts its content in `Resource.Body` with `width` `full` (the default), `page` (a detail column at `max-w-page`) or `reading`. A narrow table never scrolls sideways: give every secondary `ResourceColumn` a `dropOrder` (lowest drops first; created and owner before the rest), and leave it off the name and the primary status |
| Open record (table, file, knowledge base, document, chunk, folder, test) | No title and no ▾: the trail names it, the last crumb carries the inline rename. Crumbs are plain text (no icons, no hover popover); a deep trail keeps its first crumb and last two (on a phone, the last one) and folds the rest into one `…` menu. Its own commands are `Resource.Header` `trailActions` chips at the right end of the trail's line (Duplicate, Rename, Tags, Share, Security, then Delete, `variant: 'destructive'`), shown only to who can use them. `Resource.Options` holds what works on the content: the search and applied filter and sort chips on the left; live status (presence, import progress) in `aside` ahead of the view switch, Filter, Sort and Columns; `trailing` for Stop all and Export/Download; then `actions` (Import CSV, New chunk, Save), the main action last; `inert` until the record is read. A record page with no content controls (a test) keeps every command on the trail's line. While loading pass a `'…'` leaf: the lane shows the ancestors only, and the leaf waits for the folder chain too (`foldersSettled`) so the crumbs land together |
| Details page (a meeting, a person, a skill, an integration, a connected account) | `DetailsHeader`, or `DetailsPage` for one scrolling column of sections (`@/components/details-header/details-header`), on every details page; never a hand-built header bar or heading. Back (a `ChipLink` to the list it opened from, labelled Back; `onBack` for an unsaved-changes guard), then the subject as a read-only flush `ActivityRow` (bare mark, name, muted data line) with its commands on the right: `controls` first for what a command list cannot express (the `⋯` `RowActionsMenu` holding the rarer commands from the `row-actions` builders with Delete last, a `ChipLink` elsewhere, a `ChipDropdown`), then `actions` as `SettingsAction[]` chips in the one header order (`orderHeaderActions`: Share/Reconnect, Discard, Save, then Delete (`Trash`) or Disconnect (`Unlink`) last). Then its view tabs; a panel toggle (a meeting's Transcript, Ask) is an `active` chip on the tabs' line. An integration's Connect (workspace and organization alike) is a subject command: quiet, labelled Connect (a single non-OAuth method keeps its own label; several are a `ChipDropdown` named Connect), disabled with a `disabledReason` while unavailable, never a badge; an opened account is its own subject with Reconnect (only when it applies) and Disconnect (`variant: 'destructive'`), confirmed by the shared `DisconnectConfirmModal` ("Disconnect {account}"). Commands hide by role and, where they save through the workflow connection, pause with `editPausedReason`; rename edits the subject's name in place. While loading pass no `subject`: Back and the tabs paint first |
| Page frame | `max-w-page`, `px-page-inline` (48px), `py-page-block` (54px); a meeting's reading view is `max-w-chat` (680px); a chat's transcript and docked composer are `max-w-thread` (800px), a sent message at most `max-w-message` (544px). `Resource` grows `--spacing-page-inline` on a very wide window so its title, options and rows stop at 1600px; never cap a resource page's width with its own `max-w` |
| Home | one frame for every mode: organization Home renders Agent, Assistant, Search and Search results in `OrganizationLanding` (mode `ChipTabs`, header, full-width composer, top-aligned); workspace Home's greeting sits at the same place. Under the composer, every Home (organization, workspace, the Chrome new tab) renders `HomeSections` (`app/o/[organizationId]/home/components/home-sections`): Get started, Recents (Search documents and chats in one chip row), the visited-site tiles, then the widgets, in every mode (Search only before a query), with Customize Home (`⋯`) beside the greeting. An account widget's header holds the action its state calls for (Connect, or a visible quiet Reconnect), then a `⋯` that always starts with Hide |
| Chat composer | `UserInput` (`…/home/components/user-input`, one form, no variant) with its one `ComposerSubmitButton`; Search mode's field is `SearchInputBar`; attachments through `AttachedFilesList` (composer) and `ChatMessageAttachments` (transcript) |
| Search field | emcn `SearchField` (`placeholder` `Search {noun}…`, also its accessible name; `width='menu'` 15rem in a header (the whole row on a phone), `'fill'` in a dialog or panel; Escape clears, then blurs), never a `ChipInput` with the `Search` icon. A resource page's toolbar search (`Resource.Options` `search`) always fills the bar, its controls following at the end |
| Find in view | `FindBar` (`…/components/find-bar`; `docked` inside the browser panel). An open file's find is one `FindController` (`use-text-find.ts`) per kind behind `FileFindBar` and the Find chip (`file-viewer/file-find.tsx`): Markdown its editor plugin, PDF and Word `useDocumentFind` (rendered page text, CSS highlights), code and text `useCodeFind` (the editor's own search). Cmd/Ctrl+F opens it from anywhere on the page (`useFindShortcut` with `surfaceRef`), never from a field outside the file |
| Command palette (⌘K) | `SearchModal` (`…/sidebar/components/search-modal`), one palette for the workspace and the organization: 680px (`max-w-chat`), the field on top, 36px rows (`COMMAND_ITEM_CLASSNAME`) under caption group labels (`GROUP_HEADING_CLASSNAME`), and the key-hint footer. Destinations come first with Home leading, Settings last; Tab switches to the `alternate` (Sim Search, or Ask Sim without Search). It is the one way to search chats by what was said: a sidebar Chats section has no search of its own. The canvas block selector keeps its own `CommandSearch` / `CommandFadedList` (`connection-block-selector/command-chrome.tsx`) |
| Overflowing label / scroll region | `OverflowText` / `useScrollEdges` + `scrollFadeClass` (below) |

**One mark per verb.** Every menu row and every labelled header or row button leads with its verb's mark (`MenuAction.icon` and `SettingsAction.icon` are required; a `checked` row and Save/Discard carry none). Open, Open in new tab and Open source `ArrowUpRight` (a View that opens the item, like a synced chunk, is an Open), View `Eye` (`Eye`/`EyeOff` otherwise only show and hide), Enable `Circle`, Disable `Ban`, Mark as read `CircleCheck`, Mark as unread `Mail`, Pin `Pin` / Unpin `PinOff`, Rename and Edit `Pencil`, Share `Share`, Invite `UserPlus`, Duplicate and every Copy (Copy ID, Copy run ID, Copy) `Duplicate`, Copy link `Link`, Export and Download `Download`, Import and Upload `Upload`, Move to `FolderInput`, New, Add and Connect `Plus` (New folder `FolderPlus`), Add to chat `Blimp`, Delete, Remove and Revoke `Trash`, Disconnect `Unlink`, Leave and Sign out `LogOut`, Reconnect, Sync, Retry (the menu row and the picker row) and Try again (the retry chip) `RefreshCw`, Restore and Undo `Undo`, Resend and Re-invite `Send`, Transfer `ArrowLeftRight`, Turn off `Ban`, Manage credits `Credit`, Verify `ShieldCheck`, Stop `Square`, a done copy `Check`. A shortcut hint uses `formatShortcut` (`⌘F` on macOS, `Ctrl+F` elsewhere; `primary: false` for one without the primary modifier, `⇧L` / `Shift+L`, `⌫` / `Del`), never a hard-coded `⌘`, `⇧` or `⌫`.

**One order for a row menu**: Pin, Open (or Open in new tab), Copy link, Copy ID, Import/Export/Download, Share, Duplicate, Rename/Edit, Tags, Move to, Lock, then the rule and Delete. The `…/components/row-actions` builders carry each verb's slot, so `MenuActionItems` keeps this order by construction. Every list page's row menu (tables, files, knowledge bases, documents, workflows, and the folders of each) offers one set to someone who can edit (a reader's menu drops what they can't use, per Row actions → Read-only): Open in new tab, Copy ID, Rename, Move to (where the list has folders) and Delete, plus the item's own commands in their slots (Pin, Copy link, Export or Download, Share, Duplicate, Tags, Lock). Clicking the row opens it, so none offers a plain Open. The ⌘K palette's commands for an open record use the same labels in the same order. The selection commands and the `⋯` menu list the same verbs in the same order; an open record's `trailActions` keep their own order (above). A menu that emulates a native one (text editor, terminal, browser page) keeps that native order and banding. Sidebar menus carry no Copy link: a link is copied from a list row or the record's own controls. A sidebar section (`Section` with `collapse` from `useSidebarSectionCollapse`) lists every row, with no See more (the sidebar scrolls), and remembers on the device whether it is open. Settings sidebars (workspace, organization and account) pass the `settings` namespace, so a Settings group never shares its open state with an app-sidebar section of the same title. They also pass the open section as `reveal`, so a deep link into a closed group opens it once for that section.

**Never:**

- an arbitrary value where a token or Tailwind step exists: `text-[Npx]`, `rounded-[Npx]`, `gap-[8px]`, `size-[24px] p-0` on a `Button`, `w-[…]` on a menu
- a raw colour in app code: `#hex`, `rgb(`, `text-gray-*`, or a colour in an inline `style` (the canvas palette under `.workflow-container` and a genuinely dynamic value, such as a brand fill, are exempt)
- a hand-rolled row, list header, spinner, picker, badge, empty line, error notice, search field or pagination on a page
- a skeleton, an illustration, a centred empty box, an action inside an empty line, or a count in a section header
- a More options / Advanced collapsible in a form: every field shows, optional ones after the required
- a trailing arrow or buttons on a selectable row; an icon tile behind a row icon (row icons are bare 16px marks)
- a second variant, size or copy of a sanctioned component; extend the emcn component once instead
- a native `title=` tooltip on a DOM element: an icon button names itself with `aria-label`, a clipped label is `OverflowText`, anything else is `Tooltip`

`check:source-conventions` ratchets the mechanical ones: `raw-colour` (a raw colour in an arbitrary value, or a stock palette class like `text-gray-500`), `size-shorthand` (`h-4 w-4` → `size-4`), `overlay-z-index` (a `fixed` layer with a raw `z-N`), `native-title`, `icon-only-label` (an icon-only `Button`/`Chip` without `aria-label`) and `clipboard-direct` (`navigator.clipboard` writes outside emcn's `writeTextToClipboard`).

## Row actions

One rule app-wide; `SettingsRowActions` and `ActivityRow` implement it.

- **A row that opens a record** (`ActivityRow` with `href`, `onOpen` or `render`) is the link itself: hover fill, focus ring, no arrow, no buttons. It may carry one trailing `⋯` (`actions`, an emcn `RowActionsMenu`) beside its target for what opening does not cover, never an `Open` (a right-click menu offers Open in new tab, since the click already opens); the record's other actions live on its detail header. An Edit, Configure, Open or View action is never a button: it is the row's own open.
- **A read-only row** (`readOnly`, a row with nothing to open): inline controls only for its own state (a role dropdown, a switch). At most one visible button, the action marked `primary` (a non-destructive next step: Resend invite, Reconnect, Restore, Verify, Add key), drawn as the quiet bordered `Chip variant='border-shadow'`. Everything else goes in one trailing `⋯`, destructive items last behind a rule, each behind its confirm dialog. A row with no actions has no action lane.
- **Copy** only a hidden value (an invite link, a connect link, an ID, the secrets grid's Copy name), never one the row already shows (an email, a key's name).
- **Read-only:** hide by role, disable with a reason for temporary state. A command or control the viewer's role can never use (a row menu item, header or row button, toolbar or bar action, checkbox, add or delete control) is not rendered, never shown disabled. Read the role from the role-only flags (`hasEditRole`, `hasAdminRole` from `useUserPermissionsContext`), never `canEdit`/`canAdmin`, which also turn false while offline or when joining a workflow is refused. `disabled` is only for a temporary state (locked, offline, loading, pending, running, nothing to act on), always with a `disabledReason`; while offline that reason is `editPausedReason`, and only for commands that save through the workflow connection: a surface that saves over HTTP (skills) hides by role and never pauses. Viewing actions (Open, Open in new tab, Copy ID, Copy link, Export, Download, Download as code) stay for anyone who can view. A form field a reader can see but not change is field state, not a command: it stays, read-only.
- A `SettingsRow` whose control is the setting itself (`Set up`, `Manage`, Browser → Cookies → `Delete`) keeps its visible bordered button. Page-header and section-header actions stay quiet; a list header never carries a `⋯`.

## Tailwind

1. **No inline styles**: use Tailwind classes. Exception: a genuinely dynamic value (a hashed avatar colour, a brand tile background) that cannot be a class, or a CSS variable (below).
2. **No duplicate dark classes**: skip `dark:` when the value matches light mode.
3. **Tokens and Tailwind steps first**: `gap-2`, `rounded-md`, `size-6`, `text-caption`. An arbitrary value (`leading-[21px]`) is only for a size the scale does not name: 30px is `h-7.5`, never `h-[30px]`. **Type size is always a named token**, never `text-[14px]`, which sets font-size only and inherits a different line-height. `check:source-conventions` ratchets literal sizes the scale names, and style objects whose every value is static.
4. **Transitions**: `transition-colors` for interactive states; no scale or translate on hover.

## Conditional classes and CSS variables

Join conditional classes with `cn()` from `@sim/emcn`. A dynamic size a store owns (a resizable width) is a CSS variable the store sets on `document.documentElement` (`--sidebar-width`) and the component reads (`style={{ width: 'var(--sidebar-width)' }}`).

## Type, spacing, radii, shadows

One family: Geist (`font-sans`, inherited from `<body>`), Geist Mono for code. Never name another font.

The platform uses five sizes:

| Size | Where |
|---|---|
| `text-caption` 12px | a row's second line (`leading-4.5`, 18px), timestamps, hints, errors, status badges, tooltips, menu group headings, the sidebar's section headers, small buttons |
| `text-control` 13/18 | button labels (`Chip` `md`, `Button`), menu items, a list row's title (medium at `regular` density), a settings row's description, a dialog field's label (medium) |
| `text-sm` 14px | body, labels, field values, sidebar and chip rows, chat; prose paragraphs (chat, the composer) take `leading-body` (22px) |
| `text-lg` 18/28 | dialog titles, `font-medium tracking-title`, owned by `ChipModal` |
| `text-2xl` 24/32 | page headers, `pageHeadingClassName` |

`text-md` 16px is kept for the iOS no-zoom input floor and a settings card's section title (16/24 medium). The scale also keeps `text-micro` 10px and `text-xs` 11px (a tooltip's shortcut keys, chart axis labels). A page or widget title's letter-spacing is `tracking-title` (-0.02em). The old scale and tokens (`text-small`, `text-base`, `shadow-card`, `--muted-foreground`, …) are gone; `check:deleted-styles` fails code that still uses them and names the replacement.

| Spacing | Value | Where |
|---|---|---|
| `gap-0.5` | 2px | rows in a list or menu, toolbar buttons |
| `gap-1` | 4px | a list row's title over its detail at `regular` density (2px at the default) |
| `gap-1.5` | 6px | icon ↔ label in a chip or button |
| `gap-2` | 8px | icon ↔ label in a menu row or list row, a header ↔ its content, labelled buttons side by side, a field's label ↔ control |
| `gap-4` | 16px | between sections (settings pages: `sim-settings-pages.md` → "The frame") |
| `gap-5` | 20px | between fields in a `ChipModalBody` |
| `gap-8` | 32px | between page blocks (header, tabs, content) and chat turns (settings pages: `sim-settings-pages.md` → "The frame") |
| `p-2` / `px-2` | 8px | inside a chip, row or menu item; `px-2.5` (10px) inside a 32px button |
| `p-1` | 4px | inside menus and popovers |
| `p-6` | 24px | dialogs (header, body and footer inset, owned by `ChipModal`) |

Radii: `rounded-md` 6px (an item: menu rows, tooltips, tags, 24px controls), `rounded-lg` 8px (a control: buttons, chips, fields, triggers, list rows), `rounded-xl` 10px (menus, popovers), `rounded-card` 12px (a settings card), `rounded-2xl` 16px (dialogs, panels), `rounded-composer` 20px (the chat composer), `rounded-full` (icon-only buttons, avatars, dots, switches). `rounded-sm` 4px survives only in dense chrome. Shadows: `shadow-subtle` (a control raised off its track: the secondary button, a switch thumb), `shadow-medium` (menus, popovers), `shadow-overlay` (dialogs), `shadow-tooltip` (tooltips), `shadow-ambient` (the composer). The page behind a dialog or the ⌘K palette dims with `bg-[var(--scrim)]` and no blur; never a raw `bg-black/…`.

Control heights: 32px a button (`Chip` `md`, text `Button`), 30px a chip, field, trigger or menu row, 28px an icon button (`Button size='icon'`) or menu heading, 24px the compact control (`size='sm'` / `icon-sm`), 22px a status badge. Z-index: `--z-dropdown`, `--z-toast`, `--z-modal`, `--z-popover`, `--z-tooltip`, `--z-takeover`, `--z-shell-gate`, never a raw number.

Icons are 16px (`size-4`) in `--text-icon`, 6px (`gap-1.5`) from their label in a chip or button and 8px (`gap-2`) in a menu or list row; 14px (`size-3.5`) inside a 24px control or a badge. Equal height and width is `size-*`, never `h-N w-N`.

## States

| State | Look |
|---|---|
| Hover | the background takes `--surface-hover` (`tint-hover` over an opaque fill); text and icon ink stay put |
| Selected / open | `--surface-active` (`Chip active`, `tint-active`), held through hover |
| Focus | one keyboard ring on every button-like control (chips, buttons, tabs, segments, rows): `focusRingClass` (2px `--focus-ring`, inset: 46% ink light, the accent dark), or `focusRingOutsetClass` on a switch, checkbox or slider thumb. On a primary or destructive fill the inset ring repaints in `--text-inverse` (`focusRingOnFillClass`), since `--focus-ring` on the fill is under 3:1. emcn components apply it; a hand-rolled control imports it, never an `outline-[var(--brand-blue)]` of its own. Text fields show no ring: the caret marks focus |
| Disabled | `opacity-40` with `cursor-not-allowed`, applied by the component. Never a page-level opacity |
| Destructive | rests like its neighbours and turns red on a 10% red tint only on hover (the `destructiveHover` prop on `Chip` and `Button`, `DropdownMenuItem variant='destructive'`; the tint is `bg-error-tint`); solid `--destructive-fill` (`--text-inverse` label) only as a dialog's confirm or a `destructive` chip |
| Loading | a section or list renders nothing, not even its header, until its first load settles, unless sections below it would move (Home's Recents keeps its header over a blank row); a whole page or view shows `LoadingStatus` (spinner only; the label is sr-only); a pending control shows `Spinner`. No skeletons, no visible loading words |
| Empty | one muted line where the first row would be; no centred box, no illustration, no primary action (the header has it) |
| Error | a load failure is `QueryLoadError` or `ResourceLoadError` (above); a field's error through its `error` prop; a service incident is the app chrome's `useIncidentNotice` notification |

## Text Overflow

Use `OverflowText` from `@sim/emcn` for a constrained, single-line, read-only human label or title. It owns `min-w-0`, fade-only clipping, the conditional edge mask, and the full-value floating tooltip; pass only layout and typography through `className`. Never combine a fade or hand-written `mask-image` with `truncate`/`text-ellipsis`, and never remove the mask on hover to reveal an ellipsis. Pass the full label instead of shortening it in JavaScript first. Components that must measure a label externally use the complete `overflowTextClipClass` + conditional `overflowTextFadeClass` pair.

For a non-editable `Combobox` visual overlay, pass the same full plain value as `overlayLabel`. The combobox owns the visible overlay's fade and keeps the one reachable full-value tooltip on its interactive layer; consumers provide only the overlay's decorated content.

Use `DropdownMenuItemLabel` for a human label beside menu icons, checks, shortcuts, or actions. Bare string children are wrapped automatically; a direct rich `<span>` is only a hard-clipped escape hatch and must not be used for an ordinary text label.

Do not apply the fade universally to editable or mirrored input values, code, logs, paths, filenames that use intentional middle truncation, dense or virtualized grids, or a composite container that also holds icons/actions. Those keep their purpose-built overflow behavior. Multiline copy uses an intentional `line-clamp-*` treatment.

## Scroll Edges

A scroll region that can hide rows past an edge uses `useScrollEdges` with `scrollFadeClass` + `scrollFadeAttributes` from `@sim/emcn`: a 16px fade at an edge only while content is hidden beyond it, never at rest. Pass the element itself, held in state, when the region mounts after its owner (inside a Radix portal). A floating control over the top edge sets `--scroll-fade-inset` to its height. A sideways region (a tab row, a chip strip) uses `useScrollEdges(ref, { axis: 'x' })` with `scrollFadeXClass`. The region's baseline padding lives on the scroll box itself (so rows pass through it under the fade), and the divider at that edge belongs to the neighboring block (`border-b` above, `border-t` below), shown only while that edge is active. Never hand-roll a `mask-image` gradient or a `scrollTop > 0` effect for this.

## Font Weight

Three steps, Tailwind's stock scale, nothing else: **`font-normal` (400)**, **`font-medium` (500)**, **`font-semibold` (600)**. 400 is the document default, so body text, chip labels, sidebar items, and headings carry **no weight class at all** — they inherit. Reach for a class only to step *up* from body.

Control type is 13px at 400: the platform file defines a 450 control weight, but none of its controls use it. Never write an arbitrary weight (`font-[380]`, `font-[450]`, …) or a `--font-weight-*` variable, and never set `fontWeight` in an inline `style`: values clustered between the three steps do not read as hierarchy. Off-scale values are acceptable only where the design system cannot reach — react-email templates, which email clients render without CSS variables.

Headings inherit their weight. Tailwind preflight resets `h1`–`h6` to `font-weight: inherit`, so an `<h1>` is 400 unless you say otherwise — that is the intended look, not a bug to patch.

## Color Tokens

Contrast floors beat Paper: text meets WCAG AA (4.5:1) and every non-text mark a user must see (the focus ring, a switch's off track) meets 3:1, which is why `--focus-ring`, `--switch-unchecked` and `--text-muted` are darker than Paper draws them. A new ink or tint meets the same floor in both themes.

Two text inks and one icon ink: body `--text-primary` (80% black, `#3b3b3b`, light; `#e6e6e6` dark) for values, labels, row titles and headings; muted `--text-muted` (60% black, `#666666`; `#b0b0b0` dark) for placeholders, descriptions, timestamps and a row's detail line; icons `--text-icon`, which in light mode aliases `--text-muted` (one grey), as do the placeholder and canvas-name greys outside the canvas; text on a primary fill `--text-inverse`. `--text-secondary`, `--text-tertiary`, `--text-subtle` and `--text-body` are canvas-palette names that only emcn and the workflow canvas read: app code never writes them.

Surfaces: page `--bg`; a field or secondary button `--surface-2` (white light, `#1c1c1c` dark); resting tint (a segmented track, a source chip, a notice) `--surface-tint`; popups (menus, popovers, dialogs, toasts) `--surface-popup`; primary fill `--surface-primary` / `--surface-primary-hover` (`#3b3b3b` → `#0a0a0a` light, `#e6e6e6` → `#d4d4d4` dark); hover `--surface-hover` and selected `--surface-active` (translucent, so they show on a tinted card); tooltips `--tooltip-bg` / `--tooltip-text`. Lines: `--border` (6% black light) for dividers, cards and section rules; `--border-control` (12% black light) for the edge of a control or popup (fields, outlined and secondary buttons, menus, popovers, dialogs, toasts). An unchecked checkbox's edge is `--switch-unchecked`, like a switch's off track: the empty box is the whole control, so it meets 3:1. Dark mode draws both at `#383838`. Accent, links, unread dot, success and progress `--brand-blue` (outside the canvas an alias of `--selection`; `--brand-accent` is the canvas's added/success green and exists only in the canvas scope); `--selection` stays the interactive highlight. Error `--text-error`, warning `--warning`. Status tints come from `Badge` and the `--badge-*` families, never a hand-picked colour. A switch's off track is `--switch-unchecked`, its on track `--switch-checked`, its thumb `--switch-thumb` / `--switch-thumb-checked`. A solid destructive fill is `--destructive-fill`.

One token per role: a fill whose surface step differs by theme is a role alias in `globals.css` (`--surface-tint`, `--surface-field-tag`, `--surface-tile`, `--surface-code`, `--surface-raised` for a selected segment), never a `dark:bg-[var(--surface-N)]` swap at the call site. A new role adds its alias to every palette block.

## Exemptions

Only these surfaces keep their own palette:

- **The workflow canvas** (`.workflow-container`, `.preview-mode`, `.workflow-palette`) keeps its legacy palette, scoped in `globals.css`.
- **Auth pages** use `@sim/auth-ui`, a separate package that never imports emcn or app tokens. They follow Paper's Auth file and its Auth Light/Dark design systems, light and dark (the dark block keys off `html.dark`, so auth segments are not forced light in `ThemeProvider`). Style them only with the `--auth-*` tokens in `packages/auth-ui/src/styles.module.css` and the `au:` utilities: 32px controls with 8px radius and 13px/400 labels, a 24px/500 title, the primary action in the body ink (80% black light, `#e6e6e6` dark), secondary actions with a 12% border, provider buttons (`variant='provider'`) with a 6% border, a keyboard ring of 2px `--auth-focus` (46% ink light, `#8abeff` dark), no ring on text fields or code slots (the caret marks focus), a hover border on inputs, and 40% opacity for disabled. Loading shows the animated `AuthLoader` or an empty shell, never a skeleton.
- **react-email templates** keep inline values, since email clients render no CSS variables.

### Line weight

Every neutral line is one CSS pixel (`--border-width: 1px`), as the platform draws it; only the workflow canvas keeps a `0.5px` hairline on hidpi displays. Tailwind's `border*` and `divide-*` utilities resolve through it, as do `h-px`/`w-px` — the `px` key is overridden on **`spacing`**, not on `width`/`height`, so a line and the `-right-px`/`inset-px` offsets that position it stay in agreement.

**Line weight is a colour, never a width.** A divider is `--border` (6%), a control's or popup's edge `--border-control` (12%); both are translucent in light mode, so a line keeps its weight on a tinted band.

Draw a line with a real `border-*` utility. Never hand-roll one as `shadow-[inset_0_-1px_0_…]` — box-shadow has its own width and cannot follow the token, so such a line silently renders at double weight against every neighbor. Use an explicit numeric width (or a `ring`/`outline`) only when the line is intentionally emphasized, e.g. focus and selection affordances.

## Chip Components (consumer usage)

The chip components own their full chrome; the import paths and the props that change it (`error`, `icon`, `endAdornment`, `inputClassName`) are `emcn-components.md` → "Chip chrome — single source of truth" and "Authoring principles". Never update global styles; keep styling local to the component. `ChipModalField` controls take no `className`: pass `title`/`value`/`onChange`/`error`/`hint`/`required`/`flush` (as `app/workspace/[workspaceId]/skills/components/skill-modal/skill-modal.tsx` does).

### What className MAY carry

Layout/sizing ONLY: `flex-1`, `w-full`, `w-[Npx]`, `min-w-0`, `max-w-*`, margins. `truncate` is allowed only for the explicit overflow exceptions above, never as a general layout class. Example: `<SearchField className='min-w-0 flex-1' .../>`. NEVER re-specify canonical chrome — the component already applies it.

### Form / chip-modal layout rhythm

- **Field row** = `ChipModalField`: label↔control `gap-2` (8px), field gutter `px-2` (`px-0` when `flush`). Title = `Label` at `text-control` (13px), primary ink, medium weight; hint/error at `text-caption` (12px).
- **Modal body** (`ChipModalBody`): `gap-5` (20px) between fields, padding `px-4 pt-6 pb-6`.
- **Header/footer**: horizontal gutter `px-6` (header `pt-6`; footer `px-6 pb-6` on the popup surface), no dividing line: 24px of space separates each from the body.
- **Every body field MUST be a `ChipModalField`** — NEVER hand-roll a field row (raw `<div>` + hand-rolled `<p>`/`<label>` title + bare `ChipInput`/`ChipTextarea`). WHY: body `px-4` + field `px-2` = effective `px-6`, exactly matching the `px-6` header/footer. A hand-rolled row skips the field gutter, sits at `px-4`, and is visibly misaligned. Inline errors go through the `error` prop, not a hand-rolled `<p>`.
- **Uncovered controls** (`ChipCombobox`, `ChipDropdown`, `ChipDatePicker`, `ChipTimePicker`, `ChipSwitch`, arbitrary JSX) → `ChipModalField type='custom'` with a `title`. It still applies the `px-2` gutter and renders the canonical `Label`, so it stays aligned. Never drop such a control into a raw `<div>`, and never add a body-level wrapper `<div>` with a custom `gap-*` that fights `gap-5`.
- **Page section rhythm**: a page section is emcn `Section` (integrations, skills). Settings pages use the card frame in `sim-settings-pages.md` → "The frame", drawn by `SettingsSection` / `SettingsList`.

When a standalone labeled field outside a `ChipModal` needs the same look (e.g. `SkillImport`), match the field rhythm by hand: `flex flex-col gap-2`, a `text-control font-medium` label, `ChipInput`/`ChipTextarea` control, `text-caption` error below.
