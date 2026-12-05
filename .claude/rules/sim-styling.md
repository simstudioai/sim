---
description: Tailwind, design tokens, and emcn chip-family usage in Sim
paths:
  - "apps/sim/**/*.tsx"
  - "apps/sim/**/*.css"
  - "packages/workflow-renderer/**/*.tsx"
---

# Styling

## Tailwind

- Exact arbitrary values (`h-[26px]`) over approximations (`h-6`). Skip `dark:` when it equals the light value. `transition-colors` for interactive states.
- Store-synced sizes: the store action sets `--x` on `document.documentElement`; components read `var(--x)`.
- Icons default to `size-[14px]`.
- Three weights: `font-normal`, `font-medium`, `font-semibold`. 400 is the default, so body text, chip labels, and headings (preflight resets `h1`–`h6` to inherit) carry no weight class; add one only to step up.
- Colors: value text `--text-body`; muted, placeholder, labels `--text-muted`; icons `--text-icon`; progress and completion `--brand-blue` (`--selection` stays the interactive highlight); borders `--border`; surfaces `--surface-5` light / `--surface-4` dark; active row `--surface-active`; error `--text-error`. An undefined CSS var invalidates the declaration (a border falls back to `currentColor`), so verify a var exists.
- Tune line weight via `--border` color, never `--border-width`: browsers floor sub-pixel borders to one device pixel, so width has one usable position. Use an explicit numeric width, `ring`, or `outline` only for deliberately emphasized lines (focus, selection).
- Keep styling local to the component; never edit global styles.

## Text Scale

From the `@theme` block in `app/_styles/globals.css`: `text-micro` 10px, `text-xs` 11px, `text-caption` 12px, `text-small` 13px, `text-sm` 14px, `text-base` 15px, `text-md` 16px, `text-lg` 18px. `text-xs` is 11px here, so a caption written as `text-xs` is a pixel short. Field titles use `text-small`; hints and errors `text-caption`.

## Overflow and scroll edges

- Read-only single-line labels use `OverflowText` (fade plus full-value tooltip, never an ellipsis); pass the full label, not a JS-shortened one, and never pair a fade with `truncate`. Keep `truncate` only for editable values, code, logs, paths, and dense or virtualized grids; multiline copy uses `line-clamp-*`. Menu labels beside icons use `DropdownMenuItemLabel`; a non-editable `Combobox` passes the full value as `overlayLabel`.
- A scroll region that can hide rows uses `useScrollEdges` + `scrollFadeClass`/`scrollFadeAttributes` (`axis: 'x'` with `scrollFadeXClass` for sideways strips), never a hand-rolled `mask-image` or `scrollTop > 0` effect. Baseline padding lives on the scroll box; an edge divider belongs to the neighboring block and shows only while that edge is active. Pass the element itself (held in state) when the region mounts after its owner, e.g. in a Radix portal.

## Chip family

- The chip family is the canonical chrome and replaces the legacy primitives: `Input`→`ChipInput`, `Textarea`→`ChipTextarea`, `Modal`→`ChipModal`, `Select`/`Combobox`→`ChipSelect`/`ChipCombobox`/`ChipDropdown`, date field→`ChipDatePicker`. `ChipSwitch` is a segmented choice; a boolean toggle stays `Switch`. Context and action menus use `DropdownMenu`, never a hand-rolled popover.
- Chips own their chrome. Change it through props (`error`, `icon`, `endAdornment`, `inputClassName`), never `className`, which carries layout and sizing only (`flex-1`, `min-w-0`, `w-[Npx]`). For selection use `active`, not a variant. Chips carry no outer margin: spacing is the parent's `gap`.
- For a non-editable value use `ChipCopyInput`, `ChipTextarea viewOnly`, or `ChipModalField type='copy'`, not a greyed `disabled` input: view-only is a display mode.
- Every `ChipModalBody` field is a `ChipModalField`, taking no `className`; controls it doesn't cover go in `type='custom'` with a `title`. Why: body `px-2` + field `px-2` = `px-4`, matching the header and footer; a hand-rolled row sits at `px-2`, visibly misaligned. No body-level wrapper with its own `gap-*`.
- A standalone labeled field outside `ChipModal` (e.g. `SkillImport`) matches the rhythm by hand: `flex flex-col gap-[9px]`, muted `text-small` label, chip control, `text-caption` error.
- Modal Enter behaviour is declared on the primitive, never a listener: `ChipModalFooter` defaults to `primary` (`none` when submission needs an explicit click). `ChipConfirmModal` defaults to `dismiss`; keep it for aggregate deletes (workflow, table, knowledge base, folder) even when restorable, and use `none` for typed confirmations and severe account or access changes. Fields whose control owns Enter set `submitOnEnter={false}`.
