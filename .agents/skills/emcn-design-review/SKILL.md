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

`sim-styling.md` → "The sanctioned forms" is the one list of forms; this skill does not restate it. For every changed element, find its row in that table and flag any element that hand-rolls, duplicates, wraps or restyles the form named there. The findings this review most often makes:

- a hand-rolled row, list header, picker, tab row, badge, role control, avatar, spinner, empty line, error notice, search field or pagination
- a selectable row with an arrow, `⋯` or buttons; a row icon on a tile
- a skeleton, illustration, centred empty box, action inside an empty line, or count in a section header
- an On/Off `ChipSwitch` where a `Switch` belongs, or a `ChipSwitch` switching views where `ChipTabs` belongs
- a section or list that paints its header or a placeholder before its data arrives

## Tokens

Write the tokens in `sim-styling.md` (colour, type, spacing, radii, shadows, z-index) through CSS variables (`text-[var(--text-primary)]`). Flag Tailwind semantics (`text-muted-foreground`), raw colours (`text-gray-500`, `#333`, `rgb(`), `text-[Npx]`, `rounded-[Npx]`, a raw z-index, `--border-1`/`--border-muted` in new code, and `text-small`/`text-base` in touched UI (13px control type is `text-control`). The exemptions in `sim-styling.md` → "Exemptions" (workflow canvas, auth pages, react-email) are not findings.

## Buttons and chips

Header and action chrome is `Chip`/`ChipLink` (variants `primary`, `destructive`, `outline`, `border`, `border-shadow`; omit `variant` for the bare chip; `filled` is reserved for chip fields and triggers). Selection and toggles use the `active` prop. A single-resource Delete is a plain chip behind `ChipConfirmModal`; `destructive` is only for at-scale actions (`.claude/rules/sim-settings-pages.md` "Deleting a resource"). A bare text chip at the content edge takes `edge='start'`/`'end'`, never a negative margin. `Button` is only for icon-only toolbar controls, sized by `size`, never by `className`.

## Delete/Remove confirmations

Use `ChipConfirmModal` (title "Delete/Remove {item type}", `confirm={{ label, onClick }}`, destructive by default). Keep its fail-safe `defaultAction='dismiss'` per `.claude/rules/emcn-components.md` "Modal keyboard defaults". Put irreversible-consequence copy in `text`, in one ink: segments take only `bold`, and the destructive button carries the warning.

## Toast

`toast.success()`, `toast.error()`, `toast()` from `@sim/emcn`.

## Badges

`gray` (default) = neutral metadata, roles, types; `red` = error or failed; `green` = success or active; `amber` = processing; `orange` = paused or warning; `blue` = info. `dot` for live status. `mono`/`field` are content tags (values, mentions, field chips). One size, never restyled through `className`.

## Icons

16px (`size-4` / `size-[16px]`) in `--text-icon`, 6px (`gap-1.5`) from the label in a chip or button and 8px (`gap-2`) in a menu or list row; 14px inside a 24px control or a badge. `size-*`, never `h-N w-N`.

## States

Hover fills the background and leaves ink alone; selected holds `--surface-active`; focus is the one keyboard ring (`focusRingClass`, or `focusRingOutsetClass` on a switch, checkbox or thumb) and none on text fields; disabled is `opacity-40` with `cursor-not-allowed`; destructive rests quiet and turns red on hover. Flag any surface whose hover, focus, disabled, empty, loading or error look differs from its siblings.

## Mobile

Check at 320px and 390px with touch, then desktop and fullscreen. Use `Chip`/`ChipLink`'s `mobileIconOnly` for familiar mobile toolbar actions, preserving accessible names; keep labels for ambiguous choices. Keep navigation, primary actions, and dismissal reachable without hover or dragging; aim for 44px touch targets with compact visible icons/button faces and 16px editable text. Match behavior to the actual container or viewport breakpoint. Contain horizontal scrolling to intentional tables/code, fit overlays to the dynamic viewport, and keep the composer/actions reachable with the keyboard open. Reuse EMCN tokens and brief motion with reduced-motion support; preserve desktop geometry.

## Also flag

- Raw `<button>`/`<input>`, or legacy `Input`/`Textarea`, where a chip component fits
- Hand-rolled field rows inside a `ChipModalBody` instead of `ChipModalField`
- Imports from emcn subpaths instead of the barrel (icons come from `@sim/emcn/icons`)
- Template-literal `className` instead of `cn()`
- Inline styles for colours or static values (dynamic values are fine)
- A one-off variant, size or wrapper of a sanctioned component
