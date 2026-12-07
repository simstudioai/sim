# Frontend contract

The one set of rules for Sim's frontend: the Platform's routes in `apps/sim/app/(product)/`, the EMCN packages (`packages/emcn`, `emcn-platform`, `emcn-auth`, `emcn-docs`), the desktop renderer (`apps/desktop/src/renderer/`) and the legacy UI still on `@sim/emcn-legacy`. What each page holds comes from [the Platform brief](../../../../docs/platform-brief.md); this file is how the code keeps to it. The checks in [Verification](#verification) enforce most of it, and each failure links back to the paragraph here that states its rule. To change a rule, change this file and the check together ([Changing the rules](#changing-the-rules)).

Work through two skills: `implement-platform` to build, change or review UI, and `react-best-practices` for React mechanics (effects, state, memo, React Query, URL state, stores, list order).

## Ownership

| Package | Owns | Imported as |
| --- | --- | --- |
| `@sim/emcn` | Shared components, icons, fonts and the token registry | `@sim/emcn/<family>` |
| `@sim/emcn-platform` | Platform compositions: composer input, page column, destination tabs, recents, workspace fields | `@sim/emcn-platform/<family>` |
| `@sim/emcn-auth`, `@sim/emcn-docs` | Auth and Docs surfaces, independent of each other, composing `@sim/emcn` | `@sim/emcn-auth/<family>`, `@sim/emcn-docs/<family>` |
| `@sim/emcn-legacy` | The old styling, for routes not yet rebuilt | [Legacy UI](#legacy-ui) |

- **Who changes EMCN.** The design owner (`.github/CODEOWNERS`). Everyone else composes it as it stands: no new export, prop, variant, class or icon, and nothing passed through to a component that it does not name. `check:emcn-surface` holds the public surface to `scripts/emcn-surface.json`, which only the design owner regenerates.
- **Imports.** Across packages, only public family subpaths (`family-import`). `#emcn` and `#platform` aliases stay inside their package. No modern package depends on `@sim/emcn-legacy` (`legacy-import`) or on another surface package (`design-dependency`). A component's CSS Module sits beside it and holds only that component's recipe (`css-owner`); it stays local, with no `:global` or bare element selector (`module-escape`). Only the product routes load the Platform styles; no other Next entry reaches them (`route-reach`).
- **Product folders.** A route's `page.tsx` stays thin. A feature component lives in `<segment>/_components/<component>/<component>.tsx` with its CSS Module (`component-folder`, `feature-owner`). Once a second feature needs it, it moves to the nearest shared owner (`app/(product)/_components/`, under `_components/workspace/` for what the workspace pages share) and both callers import it from there. Never copy it, never import another feature's private component (`private-composition`), and never import another component's CSS Module (`private-recipe`). Base UI is imported only inside EMCN: a product file uses the EMCN component that owns the primitive (`primitive-owner`). Interface glyphs render only through `Icon` (`icon-owner`).
- **Paper evidence.** `packages/emcn-platform/src/catalog/` records the Paper keys behind EMCN's components: each key names an exported owner (`recipe-owner`) and a Use in a Platform screen (`paper-base`, `variant-use`), and a static specimen stays in the catalog, never on a page (`specimen-owner`). It is evidence, never a reason to add a variant.

## Design system

Every value comes from the token registry, `packages/emcn/src/styles/system.css`. Each category holds at most six names, each records the brief line that defines it, and no two names of one category hold the same value in every theme: a second role for a value joins the first name's comment (`duplicate-token`). A coincidence across categories (a radius and a padding), a value that differs in dark, and a derived name may share a value:

- **padding**: `--padding-control` (inside controls, and around the sidebar, chat header and panel), `--padding-page-inline`, `--padding-page-block` (derived: the sidebar's padding, its organization menu and a section gap, so a page's header starts level with the sidebar's Home row), `--padding-dialog`, `--padding-composer`, `--padding-popup` (derived: the popup's corner less a row's, so a menu's rows stay concentric with it)
- **gap**: `--gap-item` (items in a group, and a title over its description), `--gap-icon` (an icon and its text, and a header above what it heads), `--gap-form`, `--gap-section` (sections: the sidebar's, the palette's groups, a page's Section groups), `--gap-block` (a page's blocks: Home's, the page frame's heading, tabs and content, a chat's turns)
- **type**: `--text-sm`, `--text-base`, `--text-lg` and `--text-xl` with matching `--leading-*`; weights `--font-weight-regular` and `--font-weight-medium`
- **size**: `--size-control-sm`, `--size-control`, `--size-control-lg`, `--size-icon`, `--size-icon-sm`, `--size-touch`, and the `--size-dialog`, `--size-widget`, `--size-page`, `--size-menu`, `--size-popover`, `--size-reading` and `--size-logo` bounds
- **control geometry**: `--size-control-sm-nested`, `--inset-control-nested`, `--radius-control-sm` (a small or nested control's corner), `--padding-control-block`, `--padding-control-sm-block`: what the control sizes imply, named once
- **widths**: `--width-xs`, `--width-sm`, `--width-md`, `--width-lg`, `--width-xl`: the measures a column, a rail or a control keeps, so rows line up across a page; **marks**: `--size-dot`
- **stroke**: `--stroke-icon`, `--stroke-border`, `--stroke-focus`
- **color**: background (also the ink on a primary fill), surface, raised (a switcher's chosen segment and a switch's thumb), subtle (the one neutral tint: hover and selected fills, and every line); text, text-muted and icon (a step lighter than muted text); primary, destructive, accent and scrim, each with its hover where it has one; success and warning, each with its soft fill; and the plot colors (neutral and four series), for data marks only
- **radius**: `--radius-control` (buttons, rows, inputs, menu items, logos and small marks), `--radius-field`, `--radius-popup`, `--radius-dialog`, `--radius-full`
- **shadow, fade and motion**: `--shadow-popup`, `--shadow-dialog`, `--shadow-outline` (also the switch's chosen choice and a switch's thumb), `--shadow-field`, `--fade-size`, `--opacity-disabled`, `--duration-fast`, `--duration-fade`, `--duration-spin`, `--ease-standard`
- **layers**: `--layer-raised`, `--layer-sticky`, `--layer-overlay`, `--layer-popup`, `--layer-blocking`
- **breakpoints**: `--breakpoint-xs`, `--breakpoint-sm`, `--breakpoint-md`, `--breakpoint-lg`, `--breakpoint-xl`. Padding and gaps keep one value at every width (L285); a breakpoint changes structure only, such as the sidebar becoming a drawer

Light is the reference theme. Dark keeps each light step's relationship, so a change made in light carries its factor into dark.

- A page, a product component and an EMCN component write no literal color, length, radius, shadow, duration or font (`raw-color`, `raw-geometry`, `untokenized-style`). They read only the registry's names, a custom property the same stylesheet defines, and the shell's published `--ui-navigation-inset` and `--shell-tray-lift` (`unknown-token`); a measure the registry lacks is an expression of its names, never a step from the generated scale or a role from `component-roles.css`. They write no Tailwind utility that stands in for a token (`utility-token`). Only the foundations under `styles/`, which define the tokens, and the two pages the brief leaves on their own styling (the workflow page and the table page, `REGISTRY_EXEMPT_PAGES`) read the wider token layer. Motion and feedback timing come from tokens (`motion-timing`, `feedback-timing`). Focus paints only for the keyboard: pointer focus adds no ring, border or fill, and SearchField's hover-and-focus underline is the one exception (`focus-style`).
- A component names its values; it never mints one (L660). A token may be negated, offset by its negative half to center on an edge, doubled for both sides inside a sum (`100% - 2 * padding`), or halved inside a difference to center one thing in another; a count of lines, and a share of a container or the whole viewport, are proportions. Any other multiple or fraction of a token, and a fraction of the viewport used as a size, is a new value: use the registry name that means it (`token-arithmetic`). A stack order is a registry layer (`layer-token`). A disabled control changes only its cursor; only a primary send or submit dims, by `--opacity-disabled` (`disabled-opacity`, L449). `ControlRow` (`@sim/emcn/button/control-row`) is the workflow page's row control until its pass; every other page uses `Button` (`exempt-only`, L121, L656). A layout changes only at a registry breakpoint, written as its value because a query cannot read a custom property (`breakpoint-token`). The calendar and the charts compose their own geometry from registry values, as the brief allows (`OWN_GEOMETRY_OWNERS`, L327, L335). Code that needs a registry value as a number (a popup's offset, a virtual row's height, a terminal's font size) reads `@sim/emcn/registry`, which `bun scripts/sync-registry.ts` generates from `system.css`; the check fails when it falls out of date (`registry-mirror`).
- Type is the registry's four sizes in its two weights (docs/platform-brief.md L259–267): sm for section and menu headers and timestamps, base for buttons, body, labels and descriptions, lg for dialog and sub-view titles, xl for page headers and widget figures. Every size takes the regular weight, the buttons' and body's default; medium is the header weight and sets only lg and xl (L225, L259). An element's `data-type` names only a type master that resolves to one of those styles; the check derives that set from the generated masters and the registry (`type-scale`).
- Geist and Geist Mono are variable woff2 files owned by EMCN, loaded with `font-display: swap` under unique `EMCN Geist` names, so a legacy page's faces never change after a client navigation.

## Components

EMCN components are named after the Base UI component they implement: `Button`, `Menu`, `ContextMenu`, `Select`, `Combobox`, `Dialog`, `AlertDialog`, `Popover`, `Tabs`, `Collapsible`, `ToggleGroup`, `Toggle`, `Checkbox`, `Switch`, `Tooltip`, `ScrollArea`, `Avatar`. Base UI owns keyboard, focus, typeahead, dismissal and floating placement; EMCN owns appearance. Sim's own compositions, which Base UI has no counterpart for, keep descriptive names: `ActivityRow`, `Section`, `DataTable`, `Chart`, `CommandPalette`, `SearchField`, `EmptyState`, `StatusText`, `StatusTag`, `InlineNotice`, `FailureNotice`, `OverflowText`, `Breadcrumbs` and the field family (`TextField`, `TextAreaField`, `SelectField`, `SecretField`, `FileField`, …). Nothing in EMCN is specific to one page or section: a part only one feature uses lives with that feature.

- **A component's API is strict and small.** A caller passes data, semantic slots and callbacks. It never passes `style` or `className`, never spreads props, and never wraps a component to restyle it (`consumer-style`, `style-api`, `prop-spread`). A component declares only the variant values the catalog records (`variant-declaration`), its CSS styles only those (`variant-selector`), every recorded value has a product caller (`code-use`), and each value names its Paper key or its one-line reason in `CODE_FIRST_VARIANTS` (`variant-evidence`). A label, icon, count or width is composition, never a variant. Prefer a required prop to an optional one: every optional prop is a one-off.
- **Pickers and dialogs.** A value is picked through `Select` or `Combobox`, never a bare `<select>` or `<input type="date">` (`native-picker`). A form dialog is `Dialog`, with `steps` for a multi-step form: it owns the title, body, Cancel and confirm, holds itself open while a returned promise runs, keeps the draft and shows the message when that promise rejects, and needs a title or a label (`dialog-owner`, `dialog-name`). A question before an action is `AlertDialog` with its `pendingLabel`, `safe` when nothing is lost, never a `Dialog variant='confirm'` (`confirm-owner`). Opening a dialog focuses its first field, a confirm focuses Cancel, and closing returns focus to the opener.

One pattern per job:

| Job | Use | Never |
| --- | --- | --- |
| An action | `Button`: icon left or right, a size from the registry, `width` wrap (max width, then a fade) or full, an options menu on its right edge. An icon-only one shows its name as a tooltip on hover and focus, unless a `Tooltip` around it says more | A hand-built `<button>` with its own paint, or a `Tooltip` that only repeats an icon button's name |
| A destructive action | `Button` with `destructive`: it rests exactly as a default button and turns red on hover. Solid red only in a dialog's confirm slot. Archive reads Archive, never Delete | Red at rest, an archive icon beside Delete |
| A row that opens something | `ActivityRow`: a mark centered on the title's line, title and detail `--gap-item` apart, `options` for a "…" on hover. A non-selectable subject row is `readOnly` with its `actions` | A hand-built row, a whole-row hover on a passive row |
| A group of rows or blocks | `Section` (`size`, and `layout` list, row or columns), `--gap-section` apart, its header `--gap-icon` above its first item | A hand-written heading or spacer |
| Tabular data | `DataTable`: rows `--size-control` tall, its toolbar as the control bar, selection actions left of sorting, "…" and right-click from the row `menu`, `empty` as its no-rows line | A table built from divs, a second toolbar |
| Commands on a record | `Menu` with `actions`: icon and text rows, the destructive row last after a separator, red only on hover | A command in both the row and its menu |
| Pick one value in a toolbar | `Menu` with `options`: radio rows behind a quiet trigger that shows the value | A bordered field in a control bar |
| Filter a list | One `FilterMenu` (`app/(product)/_components/filter-menu/`) left of sort: All, then each filter (category, status, owner, or the workspace a page lists within) as a submenu of its values | A filter as its own control beside it |
| Pick a value in a form or settings row | `Select`, or `Combobox` for search or `multiple` values | A `Menu` for a saved preference |
| Commands at the pointer | `ContextMenu` around its trigger, or with the `point` a canvas or grid measured | A hand-positioned popover |
| Tabs over panels | `Tabs`, its actions beside the tab list (`tab-owner`: no hand-written `role='tab'` or `'tablist'`) | Tabs that move when the panel changes |
| Search a list | `SearchField` in the control bar's leading slot, labelled `Search <subject>…` | A hand-built input |
| Explain a field | Its label, placeholder and options; `error` for validation; `disabledReason` for a locked control (`helper-copy`: no `hint` line under a field) | A second line under the field |
| An empty list | `EmptyState`, with no create button when the page already has one | A raw `<p>` |
| A failed read or action | `FailureNotice`, with Retry where there is one: under the product shell it raises a notification, one per failure, and paints nothing, so the page keeps its chrome. A fire-and-forget action may raise a toast instead. Inside a dialog, which makes the rest of the window inert, a failure stays in the dialog, and a field's message stays on its field (`failure-owner`, `alert-owner`: no hand-written `role='alert'`) | An error banner in a page, a hand-built retry button |
| A full value on hover | `Tooltip` or `OverflowText`, three lines at most (`native-title`: no `title=` on a DOM element) | A native tooltip |
| A way back | `DirectoryBack`, which always reads Back, or `DetailHeader` in a Settings sub-view (`back-owner`) | A text button led by a back glyph |
| A state among a row's values | `StatusText` in its semantic ink; `StatusTag` for a row's trailing read-only state | A badge inside a table cell |

## Layout

- **Page frame.** `DirectoryPage` (Connect and the workspace pages) and Home share one frame: `--padding-page-inline` and `--padding-page-block`, so the title starts level with the sidebar's Home row, the title and description set as Home's greeting `--gap-item` apart, tabs `--gap-block` below, the control bar `--gap-icon` below the tabs, and each Section `--gap-section` apart. A details page leads with Back, then its subject as a read-only `ActivityRow` with its buttons on the right, then its tabs.
- **The shell's clearance.** Content that can reach the window's start edge (an expanded panel, a Settings column) clears the shell's floating controls with `--ui-navigation-inset`, the one value the shell publishes as its state changes: the collapsed sidebar's opener, and on desktop the window buttons.
- **One text edge.** Titles, tab labels, the search glyph, section headers and row marks share the page's text edge. Every hover surface (tabs, control-bar controls, rows, table rows) reaches `--padding-control` past it through `PageOverflow`; nothing else sets its own negative margin (`page-overflow`).
- **Control order.** In a control bar, a table toolbar or a row's buttons, controls run from the most destructive on the left to sorting on the right, and a page's main action ends the bar.
- **Long text never wraps a control.** A label fades at the end of its first line and shows the full text in a tooltip. Dialog titles and descriptions stay on one line.
- **Loading paints nothing.** Static chrome renders at once, and data-backed content appears when its read settles: no skeleton, shimmer, placeholder rows or loading copy (`loading-copy`). A pending button label (`Saving…`, a `pendingLabel`) is feedback, not loading copy. Read a query's `status`; never treat empty as loading.
- **Scrolling.** `ScrollArea` or `useScrollEdges` fades an edge `--fade-size` deep only where more content hides. Navigation hides its scrollbar and keeps the fades.

## Copy

- Sentence case for every literal `title`, `label` and `*Label` prop, for labels in menu, column, sort and action data, and for button and menu text (`copy-case`). Product, plan and brand names keep their capitals through `PROPER_NOUNS` and `PROPER_PHRASES` in `scripts/platform-source-rules.ts`. Write `…`, never three periods, in rendered copy and in status values (`copy-ellipsis`). No customer-facing development notice (`product-copy`).
- A confirm's title is the verb and the object, with no question mark (Delete Daily brief, Delete 3 rows), and its description keeps only the consequence. Editing saves with Save, creating says Create {noun}, adding a connection says Add {noun}, OAuth keeps Connect, and unsaved changes discard with Discard. No match reads No matching {noun}, without the query.
- A form dialog, a settings page, a `SettingsRow` and a `DetailHeader` each carry one concise description in second person with no closing period (`Select your preferred color theme`). A field carries none: a format goes in the placeholder, a bound in the label, a trade-off in the option. A line nothing else can hold (a one-time secret, an irreversible consequence, a security exposure) is named with its reason in `HELPER_COPY_OWNERS`.
- Times use the Platform formatters in `_lib/shared/time.ts` (`time-format`): now, whole minutes, hours, `1d ago`, then an ordinal date. A duration reads `2m 42s`.

## Data seam

- **Views never fetch.** Pages default to Server Components. Browser events, focus, measurement and transient UI state stay in the leaf. Real data arrives through `apps/sim/app/(product)/_lib/data`, which wraps the existing React Query hooks and maps each contract to a view model with a pure adapter. Pure helpers live in `_lib/shared/`, which imports only itself. Only `_lib/data`, `_lib/shared` and the named `platformHostModules` may import app modules (`shared-import`, `seam-closure`). Every exception names its one-line reason in `scripts/platform-allowlists.ts` (`allowlist-reason`), and an entry no check needs fails (`stale-allowlist`).
- **State ownership.** React Query owns server data (never `useState` plus `fetch`), the URL owns shareable view state through `nuqs`, Zustand owns global client state, and `useState` owns UI-only state. Server HTML never holds what only the browser stores: read it through `useClientStored`.
- **Fixtures.** Example data loads only in a build made with `SIM_PLATFORM_FIXTURES=1`, which `next.config.ts` inlines, so a normal build carries no fixture code. A page branches on that build behind a dynamic `import()` (`fixture-boundary`, `fixture-import-from-live`), a live-only page states its reason in `LIVE_ONLY_ROUTES` (`live-only-route`), and a view never branches on fixtures itself (`fixture-branch-in-view`). Never fake a backend: hide what has none and record it in the [parity ledger](_docs/org-parity.md).
- **Server reads** run the route's own application use case in process with the viewer's principal (`_lib/data/server-read.ts`) and read the result through the route contract. A first-paint read lives in `_lib/data/prefetch-<domain>.ts` under the hook's key, inside `withinPrefetchBudget`, and never blocks or fails the page.
- **Links.** Build every organization path with `surfaceHref(scope, path)`, never by hand. A moved URL redirects permanently, in `next.config.ts` or in `resolveProductRedirect` (`_lib/data/route-resolution.ts`); link to the new URL.

## Shell and pages

- **Product root.** `app/(product)/layout.tsx` is the product's root layout: it loads `styles/bootstrap.css` and `@sim/emcn-platform/styles/platform.css`, never the site's styles. One `ProductShell` wraps every organization and workspace page, so the sidebar never remounts. `proxy.ts` names the shell's resource in `x-sim-shell-scope` and its location in `x-sim-shell-path`. No route has a `loading.tsx`: the shell's `<Suspense fallback={null}>` keeps the current page on screen through a navigation.
- **Gates live on the server and arrive as data.** Hiding an entry is navigation, not authorization: the API behind every page enforces the same rule. Chat access is `mothershipAvailable`. Every redirect a URL answers from its shape and the viewer's surface is one rule in `resolveProductRedirect`.
- **Sidebar.** The org menu, search, collapse, Home, Connect, workspace and chat rows, the profile row and help are `Button`s at `--padding-control`. Pinned rows sort first; a pin sits in the row's action slot and gives way to "…" on hover.
- **Pages.** Home is the greeting, the composer, Recents and the widgets the brief names, nothing else. Sim Search is Command K, never a page: Enter on text nothing matches searches it, and Tab searches any text at once, never a chat. Connect is Apps, Skills, MCPs and Credentials on the page frame. A workspace is Workflows, Tables, Files, Knowledge bases, Logs, Teammates and Settings (`WORKSPACE_TABS`), each a `DataTable` under the frame. The Workflows canvas keeps the legacy editor's pixels by the user's decision; the chrome around it keeps every rule.
- **Settings pages** share `app/(product)/_components/settings-parts/`: `SettingsBody` with one header per page (`SettingsPageHeader`, or `DetailHeader` in a sub-view opened through `useSettingsSubview`), `SettingsRead` for a read, `SwitchRow` for an on-or-off setting (`switch-row`), `SettingsSaveBar` as the only Save and Discard (`save-owner`), and `SettingsList` with `empty` in place of an empty surface (`empty-in-surface`). A section plugs in through its folder under `settings/_components/sections/` and its entry in `_lib/data/settings-navigation.ts`.
- **Chat** reads a `ChatRuntime`. A sent message is padded like a button in the hover fill. An assistant message leads with Working for or Worked for, its tool calls and thinking collapse under it, and responses render through `ChatMarkdown`.

## Desktop

The same product entry serves the browser and `apps/desktop`. Feature-detect `window.simDesktop` only in the typed desktop adapter; Electron owns window controls, the titlebar inset and privileged operations. The desktop renderer's own windows (the dialog and the credential picker) compose `@sim/emcn` like any page and follow the theme. Exercise shell and panel changes in the real Electron window as well as in the browser.

## Auth and Docs

`@sim/emcn-auth` and `@sim/emcn-docs` each have one stylesheet entry (`auth.css`, `docs.css`) that imports `@sim/emcn/styles/global.css` and defines that surface's scoped roles; a new common color, spacing, control behavior, fade or motion belongs in `@sim/emcn`, never a surface override. Attach `data-emcn` to the document root and to portaled surfaces. Auth is light-only. In Docs, Base UI owns menu, dialog and tab behavior; authored tabs keep inactive content mounted with `hidden="until-found"` so links and find reveal it. Article routing, content compilation, search data and workflow examples stay in `apps/docs`; Docs chrome never imports legacy EMCN. After building Docs, run `test:navigation:e2e` (with `DOCS_E2E_BASE_URL` and `DOCS_NAVIGATION_REPORT_PATH`), and `test:corpus:e2e` when content component imports change.

## Legacy UI

Files on `@sim/emcn-legacy` (most of `apps/sim/components/**`, `apps/sim/ee/**` and the routes not yet rebuilt) are maintained, not extended. Fix them in place with the legacy library; build any new or rebuilt screen on EMCN under this contract, and move nothing from legacy into EMCN. The legacy library's own rules (its chip family, menu chrome, modal keyboard defaults, settings panel and tokens) are in the `implement-platform` skill's `references/legacy.md`. Legacy copy follows [Copy](#copy): no subtitle or helper line under a heading, label or field unless it prevents a mistake.

## Verification

Before calling a change done, run from the repository root:

```sh
bun run check:platform-design   # every rule id above
bun run check:platform-css
bun run check:emcn-surface
bun run check:boundaries
bun run check:audits            # every audit, these included
```

`.husky/pre-push` runs `lint:check`, `type-check` and `check:audits`, and CI runs them again, so a change that breaks a rule cannot land. Then look at the change where people use it: run the app (`bun run --cwd apps/sim dev` for live data, or `SIM_PLATFORM_FIXTURES=1 bun run --cwd apps/sim dev` for fixtures at `/o/sim/home`) and check both themes, intermediate widths, long content, keyboard and pointer. The fixture browser suites run against a fixture production build (`SIM_PLATFORM_FIXTURES=1 bun run --cwd apps/sim build`, then `bun run --cwd apps/sim test:platform:e2e`); `test:platform:live` runs `checks/live/` against a real database, and `test:platform:desktop` drives the packaged Electron app.

## Changing the rules

The brief decides what the product is; this file, the checks and their allowlists decide how the code keeps to it. The design owner reviews every change to them (`.github/CODEOWNERS`). To change a rule, edit its paragraph here and the check that enforces it in the same change, and keep the rule's id in backticks where the rule is stated, so the check's failure keeps pointing at it. An exception is an allowlist entry with its reason, never an annotation that silences a finding.
