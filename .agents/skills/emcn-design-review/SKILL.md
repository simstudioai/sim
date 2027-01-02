---
name: emcn-design-review
description: Review UI code against the emcn design system (sanctioned components, row actions, shared states, settings shell, copy, tokens) and fix or propose fixes. Use when reviewing or cleaning up any UI change, or as the design pass of `/cleanup`.
argument-hint: "[scope] [fix=true|false]"
---

# EMCN Design Review

Arguments:
- scope: what to review (default: your current changes). Examples: "diff to staging", "PR #123", "src/components/", "whole codebase"
- fix: whether to apply fixes (default: true). Set to false to only propose changes.

User arguments: $ARGUMENTS

## Steps

1. Read `.claude/rules/sim-styling.md` (the sanctioned forms, row actions, the never list, tokens and states), `.claude/rules/emcn-components.md` (the component catalogue), `.claude/rules/sim-ui-copy.md` (copy), and for any settings page `.claude/rules/sim-settings-pages.md`
2. Read the emcn public barrel at `packages/emcn/src/index.ts` to know what exists, and `apps/sim/app/_styles/globals.css` for the tokens
3. Check every changed element in scope against the rules below; a finding names the file, the line, and the sanctioned form that replaces it
4. If fix=true, apply the fixes. If fix=false, propose them without applying

---

## One form per need

`sim-styling.md` → "The sanctioned forms" is the one list of forms; this skill does not restate it. For every changed element, find its row in that table and flag any element that hand-rolls, duplicates, wraps or restyles the form named there. The findings this review most often makes:

- a hand-rolled row, checkbox row, list header, picker, tab row, badge, role control, avatar, spinner, empty line, error notice, search field or pagination
- markdown styled outside `.sim-prose` / `.sim-prose-document`, a Tailwind Typography `prose` class, or Prism imported from anywhere but `@sim/emcn/prism`
- a hard-coded `⌘`, `⇧` or `⌫` in a shortcut hint instead of `formatShortcut`
- a count in a section header
- an On/Off `ChipSwitch` where a `Switch` belongs, or a `ChipSwitch` switching views where `ChipTabs` belongs

## Row actions

Check every list row against `sim-styling.md` → "Row actions":

- a selectable row with an arrow or buttons (one trailing `⋯` beside its target is fine)
- a read-only row with more than one visible button, a destructive visible button, or actions hand-rolled instead of `SettingsRowActions`
- a destructive menu item that is not last behind a rule, or that skips its confirm dialog
- a copy action for a value the row already shows (Copy email, Copy name)
- a `⋯` on a list header
- a command shown disabled to a viewer whose role can never use it (it is hidden, read from `hasEditRole`/`hasAdminRole`, not the connection-aware `canEdit`; `disabled` is only for a temporary state such as locked or pending, with a `disabledReason`; only workflow-editor edits sent over the realtime connection also pause offline with `editPausedReason`)

## Shared states

Loading, empty, no-results and failure each have one form: nothing until the first read settles (`LoadingStatus` for a whole view, `Spinner` in a pending control), `EmptyLine` through the list's `empty`, `ResourceNoResults`, and `QueryLoadError` for a failed read (`ResourceLoadError` underneath; a notification in the shell, a band in a dialog). Flag a skeleton, a `Loading…` line, a centred or illustrated empty box, an action inside an empty line, a hand-rolled error notice, an empty line under a failed read, or a section that paints its header before its data.

## Settings shell

A settings page is a `SettingsPanel` body in the 700px frame (`sim-settings-pages.md`): no hand-rolled header, title or search; one card per section; a detail's open record in the URL through `useSettingsSubview`; Save and Discard through `saveDiscardActions()`. Flag any departure.

## Copy

Apply `sim-ui-copy.md` to every rendered string in scope: a page or modal description, a heading that repeats the page title, a row description or hint that restates its label, an `Enter X` placeholder, a tooltip on a labelled control, a toast with a needless description, a confirm body that re-asks its title, a blurb, `Failed to` / `Could not`, `Retry`, a curly apostrophe, a trailing period on one line, `...`.

## Tokens

Write the tokens in `sim-styling.md` (colour, type, spacing, radii, shadows, z-index) through CSS variables (`text-[var(--text-primary)]`). Flag Tailwind semantics (`text-muted-foreground`), raw colours (`text-gray-500`, `#333`, `rgb(`), `text-[Npx]`, `rounded-[Npx]`, a raw z-index, the canvas-palette names (`--text-secondary`, `--text-tertiary`, `--text-subtle`, `--text-body`, `--brand-accent`) outside emcn and the workflow canvas, and any class or token `check:deleted-styles` names (run it; it prints the replacement). The exemptions in `sim-styling.md` → "Exemptions" (workflow canvas, auth pages, react-email) are not findings.

## Buttons and chips

Header and action chrome is `Chip`/`ChipLink` (variants `primary`, `destructive`, `border-shadow`; omit `variant` for the bare chip; `filled` is reserved for chip fields and triggers). Selection and toggles use the `active` prop. Delete from a record's header is `deleteAction(onSelect)` (destructive, ranked last) behind `ChipConfirmModal` (`.claude/rules/sim-settings-pages.md` → "Header actions"). A bare chip at the content edge takes `edge='start'`, and a borderless `Button` leading or ending a row takes `edge='start'`/`'end'`, never a negative margin. `Button` is only for icon-only toolbar controls, sized by `size`, never by `className`.

## Alignment and motion

Check alignment against `sim-styling.md` → "Optical alignment" and motion against its "Tailwind" 4 and 5. Flag:

- a hand-written pull-out (`-ml-2`, `-mx-2`, `md:-mx-5`) on a container, row, chip or button that an owned bleed (`activityListClass`, `Section` or `CheckboxRow` `bleed`, the settings card) or `edge` already covers
- a raw `chipVariants` button whose content starts or ends with a glyph beside a label but lacks `leading`/`trailing`
- `edge` on a filled or bordered button, a badge or a field: its shape sits on the line, not its text
- an entering or exiting surface on a curve other than `ease-out`, a literal `cubic-bezier(…)`, a framer `ease` array or name, or `ease-in`
- `transition-all`, a hand-written `active:scale-`, or `behavior: 'smooth'`
- a drag tracked by mouse events, or an Enter guard that tests `isComposing` instead of `isImeKeyEvent`

## Delete/Remove confirmations

Use `ChipConfirmModal` (title `Delete {name}` or `Delete N {nouns}` per `sim-ui-copy.md`, `confirm={{ label, onClick }}`, destructive by default). Keep its fail-safe `defaultAction='dismiss'` per `.claude/rules/emcn-components.md` "Modal keyboard defaults". `text` is the consequence or nothing, in one ink: segments take only `bold`, and the destructive button carries the warning.

## Toast

`toast.success()` / `toast()` from `@sim/emcn`, title only; an error is `toastError("Couldn't …", error)` from `@/lib/api/client/error-toast` (`sim-ui-copy.md` → Toast).

## Badges

`gray` (default) = neutral metadata, roles, types; `red` = error or failed; `green` = success or active; `amber` = processing; `orange` = paused or warning; `blue` = info. `dot` for live status. `mono` / `field` / `workflow` (+ `tone`) / `brand` are content tags (values, mentions, field chips, workflow and brand marks). No size prop (height follows the kind), never restyled through `className`.

## Icons and states

Icon sizes and gaps are `sim-styling.md` → "Type, spacing, radii, shadows"; hover, selected, focus and disabled are its "States". Flag any surface whose hover, focus, disabled, empty, loading or error look differs from its siblings.

## Mobile

Check at 320px and 390px with touch, then desktop and fullscreen. Use `Chip`/`ChipLink`'s `mobileIconOnly` for familiar mobile toolbar actions, preserving accessible names; keep labels for ambiguous choices. Keep navigation, primary actions, and dismissal reachable without hover or dragging; aim for 44px touch targets with compact visible icons/button faces and 16px editable text. Match behavior to the actual container or viewport breakpoint. Contain horizontal scrolling to intentional tables/code, fit overlays to the dynamic viewport, and keep the composer/actions reachable with the keyboard open. Reuse EMCN tokens and brief motion with reduced-motion support; preserve desktop geometry.

## Also flag

- Raw `<button>`/`<input>`, or legacy `Input`/`Textarea`/`Combobox` outside the workflow canvas (`check:source-conventions` `legacy-field`), where a chip component fits
- Hand-rolled field rows inside a `ChipModalBody` instead of `ChipModalField`
- Imports from emcn subpaths instead of the barrel (icons come from `@sim/emcn/icons`)
- Template-literal `className` instead of `cn()`
- Inline styles for colours or static values (dynamic values are fine)
- A one-off variant, size or wrapper of a sanctioned component
