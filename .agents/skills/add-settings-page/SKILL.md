---
name: add-settings-page
description: Add a Sim settings page, audit settings pages against the SettingsPanel shell, or migrate a settings list to the row pattern. Use when creating a settings tab or cleaning up settings pages.
---

# Settings Page (add / audit)

`.claude/rules/sim-settings-pages.md` is the contract: read it first. This skill is the procedure.

Key paths:
- Shell: `apps/sim/app/workspace/[workspaceId]/settings/[section]/layout.tsx` (`SettingsHeaderShell`)
- `SettingsPanel`: `apps/sim/components/settings/settings-panel.tsx`
- Navigation: `apps/sim/components/settings/navigation.ts`
- Section switch: `apps/sim/app/workspace/[workspaceId]/settings/[section]/settings.tsx`
- Pages: `apps/sim/app/workspace/[workspaceId]/settings/components/<name>/<name>.tsx`; EE pages under `apps/sim/ee/<feature>/components/`

## Mode A: add a page

1. Follow "Adding a page" in the rule (navigation entry, `SECTION_MODULES`, the `effectiveSection` case).
2. Build the body inside `SettingsPanel` per "Page shape", with copy per `.claude/rules/sim-ui-copy.md`.
3. Editable state: `saveDiscardActions()` and `useSettingsUnsavedGuard` before any early return. A list that opens a detail: `useSettingsSubview`, its keys constants in the feature's `search-params.ts`.
4. Verify with the local gate in the root `CLAUDE.md`.

## Mode B: audit pages

Run each grep over `'apps/sim/**/settings/**' 'apps/sim/ee/'`, then read every match: each is a violation, an expected match named here, or a false positive you can name.

1. **Shell**: `git grep -n "flex h-full flex-col bg-\[var(--bg)\]"`. Expected: the workspace and organization `settings/layout.tsx`, `components/settings/settings-header.tsx`, and entitlement or loading gates. Anything else renders through `SettingsPanel`.
2. **Title blocks**: `git grep -nE "text-2xl|text-lg|pageHeadingClassName"`. The only settings page title is the shell's `<h1>` (a details page outside settings names its subject in `DetailsHeader`'s row); a non-heading value at that size (the credit balance) is fine.
3. **Deleted and literal styles**: `bun run check:deleted-styles` passes, and `git grep -nE "text-\[1[0-468]px\]"` returns nothing (15px and 17px have no token; `text-size-literal` in `check:source-conventions` leaves them).
4. **Shared states**: `git grep -nE "Loader|Skeleton|Load more|Previous|justify-between|ChipSwitch|\(\{.*length\}\)"`. A pending control is `Spinner` and a loading section renders nothing; load-more is `SettingsListPagination`; a label-and-control line is `SettingsRow`; an On/Off `ChipSwitch` is a `Switch` and a view switch `ChipTabs`; a section title carries no count.
5. **Page states**: read each page's queries and actions. Every read renders `QueryLoadError` on any error and reads its data through `readableData(query)`, which clears it only on `isBlockingQueryError`; a create action shows from first paint, disabled with a `disabledReason` only while the data it needs (a duplicate check's names, the options it picks from) hasn't loaded; the header search stays while a read fails; a command the viewer can never use is hidden, not disabled; a route detail's Back is `leaveToSettingsPage` (`sim-settings-pages.md` → "Detail sub-views").
6. **Frame**: `git grep -nE "\-mx-2|max-w-page|w-\[[0-9]{3}px\]|grid-cols-3|rounded-(md|lg|xl) border"`: a bleed offset, a widened column, an overflowing width or grid, or a box inside a card. The sanctioned bleeds (`activityListClass`, `CheckboxRow` `bleed`, `-mx-2` on a grid of `CheckboxRow`s, `settings-frame.ts` itself) are not findings. Then read each `SettingsSection`: every direct child is one row, and no `SettingsList` sits inside it.
7. **Rows and detail**: `git grep -nE "accessory=|useState<.*(Id|Selected)"`: no ⓘ tooltip in place of a description, and no `useState` holding an open record (use `useSettingsSubview`). Every read-only row's actions go through `SettingsRowActions` per `sim-styling.md` → "Row actions".
8. **Copy**: read every rendered string on the page against `sim-ui-copy.md`.
9. **Unsaved state**: `git grep -n "beforeunload" -- 'apps/sim/**/settings/**' 'apps/sim/ee/' 'apps/sim/components/settings/' ':(exclude,glob)**/*.test.*'` hits only `use-settings-browser-navigation.ts`; Save and Discard come from `saveDiscardActions()`.
10. **Fix** each finding with the smallest structural change; leave handlers, state, queries and gate returns alone. A size fix swaps only the class (`text-[12px]` → `text-caption`, `text-[13px]` → `text-control`, `text-[14px]` → `text-sm`).
11. **Verify** with the local gate and the affected pages' tests, then diff each file against the base and confirm every change is structural or copy.

## Mode C: migrate a list to the row pattern

1. Find candidates: `git grep -nE "MoreHorizontal|ArrowRight|ChevronRight|rounded-lg p-2"` plus any row with a trailing arrow. Classify each as a list to convert, a settings row (stays in `SettingsSection`), or a data table (stays a table).
2. Wrap the rows in `SettingsList` (`title`, `empty`, header `actions` as quiet chips) and render each as an `ActivityRow`.
3. A row that opens a record becomes selectable (`href` / `onOpen` / `render`); move its buttons to the record's detail header. A row with no detail becomes `readOnly` with `SettingsRowActions`. List every action's old and new place; drop none.
4. Verify with the local gate and the page's tests (a test that clicked a moved action now opens the row's `⋯` first), and read every converted block for lost props, conditions and `key` placement.
