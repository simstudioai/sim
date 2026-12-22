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
| Action button | `Chip` / `ChipLink` (bare by default; `primary` only for a dialog's main action or a form's own submit). The button-like variants (`primary`, `destructive`, `border-shadow`, `outline`, `border`) are the 32px button with a 13px label; a bare action beside one passes `size='md'`. `size='sm'` is the 24px small control; `iconOnly` (with `aria-label`) is a square icon chip; `edge='start'`/`'end'` lines a bare text chip's label up with the content edge (never a hand-written `-ml-2`) |
| Icon-only toolbar button | `Button variant='quiet'` (or `ghost` where the surface owns hover) at `size='icon'` (28px, round) or `size='icon-sm'` (24px, round) |
| Label, status, tag | `Badge`: `gray` (default) for neutral metadata, a colour + `dot` for status, `mono` / `field` / `workflow` / `brand` for content tags. One size |
| Select, filter, picker | `ChipDropdown` (`multiple`, `searchable`, `groups`); `ChipCombobox` only for typed search over large, async or virtualized sets |
| Date / time | `ChipDatePicker` / `ChipTimePicker` |
| Text field | `ChipInput`, `ChipTextarea`, `ChipCopyInput` (view-only) |
| Dialog / confirm | `ChipModal` + `ChipModalField`; `ChipConfirmModal` for every delete or remove |
| Action menu | `DropdownMenu` with `width='menu'`; Delete rows take `variant='destructive'` |
| On/off setting | `Switch`, in a `SettingsRow` on a settings page |
| Choice between a few values | `ChipSwitch` (one size) |
| In-page view switch (Home modes, People, Meetings, settings views) | `ChipTabs`; a tabbed dialog uses `ChipModalTabs` |
| Role | `RoleSelect` (`…/team-management/components/role-controls`): a `ChipDropdown` when the viewer can change it, otherwise a `gray` `Badge`, in the same fixed-width slot |
| Person | emcn `Avatar size='xs'`: a photo or the initial on the neutral disc. A per-person colour belongs only to live presence (cursors) |
| Loading | a page or view: `LoadingStatus` (`@/components/ui/loading-status`), or a resource route's `ResourceChromeFallback` with `loadingLabel`; a section or list: nothing until its data arrives; a pending control: emcn `Spinner` (14px ring in the current ink). `ThinkingLoader` lives only in `logo-mark` |
| List of records | emcn `Section` + `ActivityRow`; on a settings page `SettingsList` (see `sim-settings-pages.md` → "Lists: one row pattern") |
| Empty list | the list's `empty` line (`Section empty`, `SettingsList empty`, `Resource.Table emptyState`), `SettingsEmptyState`, or `ResourceEmptyLine` on a resource page without a table; a search that matched nothing is `ResourceNoResults` (one line plus Clear) |
| View-level notice (an access gate, a missing item) | `EmptyState` (`@/components/empty-state/empty-state`): a title and a muted line, left-aligned on the content edge |
| Load failure | `ResourceLoadError` (error ink on a 10% error tint, `Try again` on the right); `SettingsQueryErrorState` wraps it in settings |
| Pagination | `SettingsListPagination` (one `Load more` with its own retry) |
| Settings page | `SettingsPanel` (header `search`, with `search.trailing` for a filter or sort), `SettingsSection`, `SettingsRow`, `SettingsField` |
| Organization page | `Resource` with `Resource.Header` |
| Page frame | `max-w-page`, `px-page-inline` (48px), `py-page-block` (54px); a meeting's reading view uses `READING_COLUMN_CLASS` (`max-w-chat`, 680px) |
| Home | one frame for every mode: organization Home renders Agent, Assistant, Search and Search results in `OrganizationLanding` (mode `ChipTabs`, header, full-width composer, top-aligned); workspace Home's greeting sits at the same place |
| Chat composer | `UserInput` (one form, no variant) with its one `ComposerSubmitButton`; Search mode's field is `SearchInputBar`; attachments through `AttachedFilesList` (composer) and `ChatMessageAttachments` (transcript) |
| Find in view | `FindBar` (`docked` inside the browser panel) |
| Command palette (⌘K) | `SearchModal` (`…/sidebar/components/search-modal`), one palette for the workspace and the organization: 680px (`max-w-chat`), the field on top, 36px rows (`COMMAND_ITEM_CLASSNAME`) under caption group labels (`GROUP_HEADING_CLASSNAME`), and the key-hint footer. Destinations come first with Home leading, Settings last; Tab switches to the `alternate` (Sim Search, or Ask Sim without Search). The canvas block selector keeps `CommandSearch` / `CommandFadedList` |
| Overflowing label / scroll region | `OverflowText` / `useScrollEdges` + `scrollFadeClass` (below) |

**Never:**

- an arbitrary value where a token or Tailwind step exists: `text-[Npx]`, `rounded-[Npx]`, `gap-[8px]`, `size-[24px] p-0` on a `Button`, `w-[…]` on a menu
- a raw colour in app code: `#hex`, `rgb(`, `text-gray-*`, or a colour in an inline `style` (the canvas palette under `.workflow-container` and a genuinely dynamic value, such as a brand fill, are exempt)
- a hand-rolled row, list header, spinner, picker, badge, empty line, error notice, search field or pagination on a page
- a skeleton, an illustration, a centred empty box, an action inside an empty line, or a count in a section header
- a trailing arrow, a `⋯` menu or buttons on a selectable row; an icon tile behind a row icon (row icons are bare 16px marks)
- a second variant, size or copy of a sanctioned component; extend the emcn component once instead

## Tailwind

1. **No inline styles**: use Tailwind classes. Exception: a genuinely dynamic value (a hashed avatar colour, a brand tile background) that cannot be a class, or a CSS variable (see CSS Variables below).
2. **No duplicate dark classes**: skip `dark:` when the value matches light mode.
3. **Tokens and Tailwind steps first**: `gap-2`, `rounded-md`, `size-6`, `text-caption`. An arbitrary value (`h-[30px]`, `leading-[18px]`) is only for a size the scale does not name. **Type size is always a named token**, never `text-[14px]`, which sets font-size only and inherits a different line-height. `check:source-conventions` ratchets literal sizes the scale names, and style objects whose every value is static.
4. **Transitions**: `transition-colors` for interactive states; no scale or translate on hover.

## Conditional Classes

```typescript
import { cn } from '@sim/emcn'

<div className={cn(
  'base-classes',
  isActive && 'active-classes',
  disabled ? 'opacity-60' : 'hover:bg-accent'
)} />
```

## CSS Variables

For dynamic values (widths, heights) synced with stores:

```typescript
// In store
setWidth: (width) => {
  set({ width })
  document.documentElement.style.setProperty('--sidebar-width', `${width}px`)
}

// In component
<aside style={{ width: 'var(--sidebar-width)' }} />
```

## Type, spacing, radii, shadows

One family: Geist (`font-sans`; `font-season` and `font-body` resolve to it), Geist Mono for code. Never name another font.

The platform uses five sizes:

| Size | Where |
|---|---|
| `text-caption` 12px | a row's second line (`leading-4`), timestamps, hints, errors, badges, tooltips, menu group headings, the sidebar's section headers, small buttons |
| `text-control` 13/18 | button labels (`Chip` `md`, `Button`), menu items, a list row's title (medium), a settings row's description, a dialog field's label (medium) |
| `text-sm` 14px | body, labels, field values, sidebar and chip rows, chat; prose paragraphs (chat, a dialog's description, the composer) take `leading-body` (22px) |
| `text-lg` 18/28 | dialog titles, `font-medium tracking-[-0.01em]`, owned by `ChipModal` |
| `text-2xl` 24/32 | page headers, `pageHeadingClassName` |

`text-md` 16px is kept for the iOS no-zoom input floor and a settings card's section title (16/24 medium). The scale also keeps `text-micro` 10px, `text-xs` 11px (a tooltip's shortcut keys), `text-small` 13px and `text-base` 15px for dense chrome that already uses them; new and touched UI moves `text-small` to `text-control` (same size, the control's 18px leading).

| Spacing | Value | Where |
|---|---|---|
| `gap-0.5` | 2px | rows in a list or menu, toolbar buttons |
| `gap-1` | 4px | a list row's title over its detail |
| `gap-1.5` | 6px | icon ↔ label in a chip or button |
| `gap-2` | 8px | icon ↔ label in a menu row or list row, a header ↔ its content, labelled buttons side by side, a field's label ↔ control |
| `gap-4` | 16px | between sections |
| `gap-5` | 20px | between fields in a `ChipModalBody` |
| `gap-8` | 32px | between page blocks (header, tabs, content) and chat turns |
| `p-2` / `px-2` | 8px | inside a chip, row or menu item; `px-2.5` (10px) inside a 32px button |
| `p-1` | 4px | inside menus and popovers |
| `p-6` | 24px | dialogs (header, body and footer inset, owned by `ChipModal`) |

Radii: `rounded-md` 6px (an item: menu rows, tooltips, tags, 24px controls), `rounded-lg` 8px (a control: buttons, chips, fields, triggers, list rows), `rounded-xl` 10px (menus, popovers), `rounded-card` 12px (a settings card), `rounded-2xl` 16px (dialogs, panels), `rounded-composer` 20px (the chat composer), `rounded-full` (icon-only buttons, avatars, dots, switches). `rounded-sm` 4px survives only in dense chrome. Shadows: `shadow-subtle` (a control raised off its track: the secondary button, a switch thumb), `shadow-medium` (menus, popovers), `shadow-overlay` (dialogs), `shadow-tooltip` (tooltips), `shadow-ambient` (the composer), `shadow-card`.

Control heights: 32px a button (`Chip` `md`, text `Button`), 30px a chip, field, trigger or menu row, 28px an icon button (`Button size='icon'`) or menu heading, 24px the compact control (`size='sm'` / `icon-sm`), 22px a status badge. Z-index: `--z-dropdown`, `--z-toast`, `--z-modal`, `--z-popover`, `--z-tooltip`, `--z-takeover`, `--z-shell-gate`, never a raw number.

Icons are 16px (`size-4` or `size-[16px]`) in `--text-icon`, 6px (`gap-1.5`) from their label in a chip or button and 8px (`gap-2`) in a menu or list row; 14px (`size-[14px]`) inside a 24px control or a badge. Equal height and width is `size-*`, never `h-N w-N`.

## States

| State | Look |
|---|---|
| Hover | the background takes `--surface-hover` (`tint-hover` over an opaque fill); text and icon ink stay put |
| Selected / open | `--surface-active` (`Chip active`, `tint-active`), held through hover |
| Focus | one keyboard ring on every button-like control (chips, buttons, tabs, segments, rows): `focusRingClass` (2px `--focus-ring`, inset: 46% ink light, the accent dark; Paper draws 30%, raised to meet the 3:1 non-text minimum), or `focusRingOutsetClass` on a switch, checkbox or slider thumb. emcn components apply it; a hand-rolled control imports it, never an `outline-[var(--brand-blue)]` of its own. Text fields show no ring: the caret marks focus |
| Disabled | `opacity-40` with `cursor-not-allowed`, applied by the component. Never a page-level opacity |
| Destructive | rests like its neighbours and turns red on a 10% red tint only on hover (`DESTRUCTIVE_HOVER_CLASS`, `DropdownMenuItem variant='destructive'`); solid `--destructive-fill` (white text) only as a dialog's confirm or a `destructive` chip |
| Loading | a section or list renders nothing, not even its header, until its first load settles; a whole page or view shows `LoadingStatus`; a pending control shows `Spinner`. No skeletons |
| Empty | one muted line where the first row would be; no centred box, no illustration, no primary action (the header has it) |
| Error | `ResourceLoadError`; a field's error through its `error` prop |

## Text Overflow

Use `OverflowText` from `@sim/emcn` for a constrained, single-line, read-only human label or title. It owns `min-w-0`, fade-only clipping, the conditional edge mask, and the full-value floating tooltip; pass only layout and typography through `className`. Never combine a fade or hand-written `mask-image` with `truncate`/`text-ellipsis`, and never remove the mask on hover to reveal an ellipsis. Pass the full label instead of shortening it in JavaScript first. Components that must measure a label externally use the complete `overflowTextClipClass` + conditional `overflowTextFadeClass` pair.

For a non-editable `Combobox` visual overlay, pass the same full plain value as `overlayLabel`. The combobox owns the visible overlay's fade and keeps the one reachable full-value tooltip on its interactive layer; consumers provide only the overlay's decorated content.

Use `DropdownMenuItemLabel` for a human label beside menu icons, checks, shortcuts, or actions. Bare string children are wrapped automatically; a direct rich `<span>` is only a hard-clipped escape hatch and must not be used for an ordinary text label.

Do not apply the fade universally to editable or mirrored input values, code, logs, paths, filenames that use intentional middle truncation, dense or virtualized grids, or a composite container that also holds icons/actions. Those keep their purpose-built overflow behavior. Multiline copy uses an intentional `line-clamp-*` treatment.

## Scroll Edges

A scroll region that can hide rows past an edge uses `useScrollEdges` with `scrollFadeClass` + `scrollFadeAttributes` from `@sim/emcn`: a 16px fade at an edge only while content is hidden beyond it, never at rest. The region's baseline padding lives on the scroll box itself (so rows pass through it under the fade), and the divider at that edge is drawn by the neighboring block, conditional on the same edge. Never hand-roll a `mask-image` gradient or a `scrollTop > 0` effect for this.

## Font Weight

Three steps, Tailwind's stock scale, nothing else: **`font-normal` (400)**, **`font-medium` (500)**, **`font-semibold` (600)**. 400 is the document default, so body text, chip labels, sidebar items, and headings carry **no weight class at all** — they inherit. Reach for a class only to step *up* from body.

Control type is 13px at 400: the platform file defines a 450 control weight, but none of its controls use it. Never write an arbitrary weight (`font-[380]`, `font-[450]`, …) or a `--font-weight-*` variable, and never set `fontWeight` in an inline `style`: values clustered between the three steps do not read as hierarchy. Off-scale values are acceptable only where the design system cannot reach — react-email templates, which email clients render without CSS variables.

Headings inherit their weight. Tailwind preflight resets `h1`–`h6` to `font-weight: inherit`, so an `<h1>` is 400 unless you say otherwise — that is the intended look, not a bug to patch.

## Color Tokens

Two text inks and one icon ink: body `--text-primary` (80% black, `#3b3b3b`, light; `#e6e6e6` dark; `--text-body` is the same value) for values, labels, row titles and headings; muted `--text-muted` (60% black, `#6c6c6c`; `#b0b0b0` dark) for placeholders, descriptions, timestamps and a row's detail line (`--text-secondary`, `--text-tertiary` and `--text-subtle` resolve to the muted ink: write `--text-muted` in new code); icons `--text-icon`; text on a primary fill `--text-inverse`.

Surfaces: page `--bg`; a field or secondary button `--surface-2` (white light, `#1c1c1c` dark); resting tint (a segmented track, a source chip) `--surface-5` light / `--surface-4` dark; popups (menus, popovers, dialogs, toasts) `--surface-popup`; primary fill `--surface-primary` / `--surface-primary-hover` (`#3b3b3b` → `#0a0a0a` light, `#e6e6e6` → `#d4d4d4` dark); hover `--surface-hover` and selected `--surface-active` (translucent, so they show on a tinted card); tooltips `--tooltip-bg` / `--tooltip-text`. Lines: `--border` (6% black light) for dividers, cards and section rules; `--border-control` (12% black light) for the edge of a control or popup (fields, outlined and secondary buttons, checkboxes, menus, popovers, dialogs, toasts). Dark mode draws both at `#383838`. `--border-1` and `--border-muted` are legacy aliases of `--border`. Accent, links, unread dot and progress `--brand-blue` (`--brand-accent`, `--success` and `--text-success` are the same blue outside the workflow canvas); `--selection` stays the interactive highlight. Error `--text-error`, warning `--warning`. Status tints come from `Badge` and the `--badge-*` families, never a hand-picked colour. A switch's off track is `--switch-unchecked`, its on track `--switch-checked`, its thumb `--switch-thumb` / `--switch-thumb-checked`. A solid destructive fill is `--destructive-fill`.

## Exemptions

Only these surfaces keep their own palette:

- **The workflow canvas** (`.workflow-container`, `.preview-mode`, `.workflow-palette`) keeps its legacy palette, scoped in `globals.css`.
- **Auth pages** use `@sim/auth-ui`, a separate package that never imports emcn or app tokens. They follow Paper's Auth file and its Auth Light/Dark design systems, light and dark (the dark block keys off `html.dark`, so auth segments are not forced light in `ThemeProvider`). Style them only with the `--auth-*` tokens in `packages/auth-ui/src/styles.module.css` and the `au:` utilities: 32px controls with 8px radius and 13px/400 labels, a 24px/500 title, the primary action in the body ink (80% black light, `#e6e6e6` dark), secondary actions with a 12% border, provider buttons (`variant='provider'`) with a 6% border, a keyboard ring of 2px `--auth-focus` (30% ink light, `#8abeff` dark), no ring on text fields or code slots (the caret marks focus), a hover border on inputs, and 40% opacity for disabled. Loading shows the animated `Loader` or an empty shell, never a skeleton.
- **react-email templates** keep inline values, since email clients render no CSS variables.

### Line weight

Every neutral line is one CSS pixel (`--border-width: 1px`), as the platform draws it; only the workflow canvas keeps a `0.5px` hairline on hidpi displays. Tailwind's `border*` and `divide-*` utilities resolve through it, as do `h-px`/`w-px` — the `px` key is overridden on **`spacing`**, not on `width`/`height`, so a line and the `-right-px`/`inset-px` offsets that position it stay in agreement.

**Line weight is a colour, never a width.** A divider is `--border` (6%), a control's or popup's edge `--border-control` (12%); both are translucent in light mode, so a line keeps its weight on a tinted band.

Draw a line with a real `border-*` utility. Never hand-roll one as `shadow-[inset_0_-1px_0_…]` — box-shadow has its own width and cannot follow the token, so such a line silently renders at double weight against every neighbor. Use an explicit numeric width (or a `ring`/`outline`) only when the line is intentionally emphasized, e.g. focus and selection affordances.

## Chip Components (consumer usage)

The chip family is the canonical chrome: `ChipInput`, `ChipTextarea`, `ChipModal`/`ChipModalField`, `ChipDropdown`/`ChipCombobox`, `ChipSwitch` (a segmented choice; a boolean toggle stays `Switch`), `ChipDatePicker`/`ChipTimePicker`, `Chip`/`ChipLink`, `Badge`; `DropdownMenu` for context/action menus. Import components, `cn`, and tokens from the `@sim/emcn` barrel and icons from `@sim/emcn/icons`; never deep-import other component subpaths. Never update global styles; keep styling local to the component.

`ChipInput`, `ChipTextarea`, `ChipModal*` own their full chrome. Consumers describe intent through PROPS; they never re-style the chrome. The canonical chrome lives in `packages/emcn/src/components/chip/chrome.ts` (all tokens are re-exported from the `@sim/emcn` barrel — no subpath import needed) — never hand-roll `rounded-lg`/`border`/`bg-[var(--surface-5)]`/`h-[30px]`/`px-2`/`text-sm`/focus rings.

### Props over className

- **Errors** → `error` prop. Never `className={cn(err && 'border-[var(--text-error)]')}`.
- **Leading icon** → `icon` prop (rendered 16px in `--text-icon`).
- **Trailing buttons** (reveal/copy/fetch) → `endAdornment`.
- **Inner-input styling** (e.g. `font-mono`, number-spinner reset) → `inputClassName` (ChipInput only).
- **`ChipModalField` controls take NO className.** Pass `title`/`value`/`onChange`/`error`/`hint`/`required`/`flush`. The field owns label, control, and error/hint rendering. See `app/workspace/[workspaceId]/skills/components/skill-modal/skill-modal.tsx`.

### What className MAY carry

Layout/sizing ONLY: `flex-1`, `w-full`, `w-[Npx]`, `min-w-0`, `max-w-*`, margins. `truncate` is allowed only for the explicit overflow exceptions above, never as a general layout class. Example: `<ChipInput icon={Search} className='min-w-0 flex-1' .../>` (`app/workspace/[workspaceId]/integrations/integrations.tsx`). NEVER re-specify canonical chrome — the component already applies it.

### Form / chip-modal layout rhythm

- **Field row** = `ChipModalField`: label↔control `gap-2` (8px), field gutter `px-2` (`px-0` when `flush`). Title = `Label` at `text-control` (13px), primary ink, medium weight; hint/error at `text-caption` (12px).
- **Modal body** (`ChipModalBody`): `gap-5` (20px) between fields, padding `px-4 pt-6 pb-6`.
- **Header/footer**: horizontal gutter `px-6` (header `pt-6`; footer `px-6 pb-6` on the popup surface), no dividing line: 24px of space separates each from the body.
- **Every body field MUST be a `ChipModalField`** — NEVER hand-roll a field row (raw `<div>` + hand-rolled `<p>`/`<label>` title + bare `ChipInput`/`ChipTextarea`). WHY: body `px-4` + field `px-2` = effective `px-6`, exactly matching the `px-6` header/footer. A hand-rolled row skips the field gutter, sits at `px-4`, and is visibly misaligned. Inline errors go through the `error` prop, not a hand-rolled `<p>`.
- **Uncovered controls** (`ChipCombobox`, `ChipDropdown`, `ChipDatePicker`, `ChipTimePicker`, `ChipButtonGroup`, arbitrary JSX) → `ChipModalField type='custom'` with a `title`. It still applies the `px-2` gutter and renders the canonical `Label`, so it stays aligned. Never drop such a control into a raw `<div>`, and never add a body-level wrapper `<div>` with a custom `gap-*` that fights `gap-5`.
- **Page section rhythm** (integrations/skills): muted `text-sm` label, the body 8px below it, no divider; sections stacked `gap-8` (the platform's 32px block gap). **Settings** pages instead use Paper's frame: a 700px column, each section a 16px medium title 12px above a bordered card, sections 24px apart (`sim-settings-pages.md` → "The frame"). Reuse `SettingsSection` / `SettingsList` (`app/workspace/[workspaceId]/settings/components/`), which render both, rather than re-deriving either.

When a standalone labeled field outside a `ChipModal` needs the same look (e.g. `SkillImport`), match the field rhythm by hand: `flex flex-col gap-2`, a `text-control font-medium` label, `ChipInput`/`ChipTextarea` control, `text-caption` error below.
