---
name: emcn-design-review
description: Review UI code for alignment with the emcn design system — components, tokens, patterns, and conventions
argument-hint: "[scope] [fix=true|false]"
---

# EMCN Design Review

Arguments:
- scope: what to review (default: your current changes). Examples: "diff to staging", "PR #123", "src/components/", "whole codebase"
- fix: whether to apply fixes (default: true). Set to false to only propose changes.

User arguments: $ARGUMENTS

## Context

This codebase uses **emcn**, a custom component library built on Radix UI primitives with CVA variants and CSS variable design tokens. All UI must use emcn components and tokens.

## Steps

1. Read `.claude/rules/sim-styling.md` (the sanctioned-forms table, the never list, tokens and states), `.claude/rules/emcn-components.md` (the component catalogue), and for any settings page `.claude/rules/sim-settings-pages.md`
2. Read the emcn public barrel at `packages/emcn/src/index.ts` to know what exists, and `apps/sim/app/_styles/globals.css` for the tokens
3. Check every changed element in scope against the rules below; a finding names the file, the line, and the sanctioned form that replaces it
4. If fix=true, apply the fixes. If fix=false, propose them without applying

---

## One form per need

Every UI need has one sanctioned form (the table in `sim-styling.md`). Flag each hand-rolled or duplicated copy and move it onto that form:

- Labels and status → `Badge`. Pickers and filters → `ChipDropdown` (`ChipCombobox` only for typed search over large sets). Dates and times → `ChipDatePicker` / `ChipTimePicker`
- Actions → `Chip` / `ChipLink` (`size='sm'`, `iconOnly`); icon-only toolbar controls → `Button` `quiet`/`ghost` at `size='icon'` or `'icon-sm'`
- Loading → `Spinner`, or `LoadingStatus` for a whole view
- Lists → `Section` + `ActivityRow` (`SettingsList` in settings); empty → the list's `empty` line or `SettingsEmptyState`; load failure → `ResourceLoadError` / `SettingsQueryErrorState`; pagination → `SettingsListPagination`
- Settings → `SettingsPanel` (search and `search.trailing`), `SettingsSection`, `SettingsRow`, `SettingsField`
- Pages → `max-w-page px-page-inline py-page-block`; organization pages `Resource` / `Resource.Header`; reading views `READING_COLUMN_CLASS`
- Chat → `UserInput` with `ComposerSubmitButton`, `AttachedFilesList` / `ChatMessageAttachments`; find → `FindBar`
- Menus → `DropdownMenu` with `width='menu'` and `variant='destructive'` on Delete rows; confirms → `ChipConfirmModal`

## Rows

A selectable `ActivityRow` is the whole target: no trailing arrow, no `⋯`, no buttons. A read-only row shows its actions as visible quiet buttons, destructive first and red only on hover, always confirmed; a `⋯` menu only for more than three actions. Row icons are bare 16px marks, never on a tile.

## Tokens

Write CSS variables (`text-[var(--text-primary)]`), never Tailwind semantics (`text-muted-foreground`) or raw colours (`text-gray-500`, `#333`, `rgb(`). The canvas palette under `.workflow-container` is exempt.

- **Ink**: body `--text-primary`, muted `--text-muted`, icons `--text-icon`, inverse `--text-inverse`, error `--text-error`, accent `--brand-blue`
- **Surfaces**: `--bg`, `--surface-5` (resting tint), `--surface-popup`, `--surface-primary`, `--surface-hover`, `--surface-active` (`tint-hover` / `tint-active` over an opaque fill)
- **Lines**: `--border` (`--border-1` / `--border-muted` are legacy aliases: flag new uses)
- **Type**: `text-caption`, `text-sm`, `text-lg`, `text-2xl`; never `text-[Npx]`; flag `text-small`/`text-base`/`text-md` in touched UI
- **Radii**: `rounded-sm` / `rounded-md` / `rounded-xl` / `rounded-2xl` / `rounded-full`, never `rounded-[Npx]`
- **Z-index**: `--z-dropdown`, `--z-toast`, `--z-modal`, `--z-popover`, `--z-tooltip`, `--z-takeover`, `--z-shell-gate`
- **Shadows**: `shadow-subtle`, `shadow-medium`, `shadow-overlay`, `shadow-ambient`, `shadow-card`
- **Status tints**: `Badge` variants and the `--badge-*` families

## Buttons and chips

Header and action chrome is `Chip`/`ChipLink` (variants `primary`, `destructive`, `outline`, `border`, `border-shadow`; omit `variant` for the bare chip; `filled` is reserved for chip fields and triggers). Selection and toggles use the `active` prop. A single-resource Delete is a plain chip behind `ChipConfirmModal`; `destructive` is only for at-scale actions (`.claude/rules/sim-settings-pages.md` "Deleting a resource"). `Button` is only for icon-only toolbar controls, sized by `size`, never by `className`.

## Delete/Remove confirmations

Use `ChipConfirmModal` (title "Delete/Remove {item type}", `confirm={{ label, onClick }}`, destructive by default). Keep its fail-safe `defaultAction='dismiss'` per `.claude/rules/emcn-components.md` "Modal keyboard defaults". Put irreversible-consequence copy in `text`.

## Toast

`toast.success()`, `toast.error()`, `toast()` from `@sim/emcn`.

## Badges

`gray` (default) = neutral metadata, roles, types; `red` = error or failed; `green` = success or active; `amber` = processing; `orange` = paused or warning; `blue` = info. `dot` for live status. `mono`/`field` are content tags (values, mentions, field chips). One size, never restyled through `className`.

## Icons

16px (`size-4` / `size-[16px]`) in `--text-icon`, 8px (`gap-2`) from the label; 14px inside a 24px control or a badge. `size-*`, never `h-N w-N`.

## States

Hover fills the background and leaves ink alone; selected holds `--surface-active`; focus is the emcn component's own (a self-drawn one is the inset 2px `--brand-blue` outline); disabled is the component's own dim with `cursor-not-allowed`; destructive rests quiet and turns red on hover. Flag any surface whose hover, focus, disabled, empty, loading or error look differs from its siblings.

## Mobile

Check at 320px and 390px with touch, then desktop and fullscreen. Use `Chip`/`ChipLink`'s `mobileIconOnly` for familiar mobile toolbar actions, preserving accessible names; keep labels for ambiguous choices. Keep navigation, primary actions, and dismissal reachable without hover or dragging; aim for 44px touch targets with compact visible icons/button faces and 16px editable text. Match behavior to the actual container or viewport breakpoint. Contain horizontal scrolling to intentional tables/code, fit overlays to the dynamic viewport, and keep the composer/actions reachable with the keyboard open. Reuse EMCN tokens and brief motion with reduced-motion support; preserve desktop geometry.

## Also flag

- Raw `<button>`/`<input>`, or legacy `Input`/`Textarea`/`Modal`, where a chip component fits
- Hand-rolled field rows inside a `ChipModalBody` instead of `ChipModalField`
- Imports from emcn subpaths instead of the barrel (icons come from `@sim/emcn/icons`)
- Template-literal `className` instead of `cn()`
- Inline styles for colours or static values (dynamic values are fine)
- A one-off variant, size or wrapper of a sanctioned component
