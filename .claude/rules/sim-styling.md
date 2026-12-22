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
| Action button | `Chip` / `ChipLink` (bare by default; `primary` only for a dialog's main action or a form's own submit). `size='sm'` is the 24px small control; `iconOnly` (with `aria-label`) is a square icon chip; `edge='start'`/`'end'` lines a bare text chip's label up with the content edge (never a hand-written `-ml-2`) |
| Icon-only toolbar button | `Button variant='quiet'` (or `ghost` where the surface owns hover) at `size='icon'` (30px) or `size='icon-sm'` (24px) |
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

The platform uses four sizes: `text-caption` 12px (section and menu headers, a row's second line, timestamps, hints, errors, small buttons; pair `leading-[18px]` on a row's detail line), `text-sm` 14px (everything else: buttons, rows, body, labels, inputs, menu items, chat), `text-lg` 18px (dialog titles, `font-medium tracking-[-0.02em]`, owned by `ChipModal`), `text-2xl` 24px (page headers, `pageHeadingClassName`). The scale in `globals.css` also keeps `text-micro` 10px, `text-xs` 11px, `text-small` 13px, `text-base` 15px and `text-md` 16px for dense chrome that already uses them; new and touched UI moves to the four sizes (`text-small` → `text-sm` for a label or title, `text-caption` for a secondary line).

| Spacing | Value | Where |
|---|---|---|
| `gap-0.5` | 2px | rows in a list or menu, toolbar buttons, a title over its detail |
| `gap-2` | 8px | icon ↔ label in every control, a header ↔ its content, labelled buttons side by side |
| `gap-4` | 16px | between sections, and between fields in a `ChipModalBody` |
| `gap-8` | 32px | between page blocks (header, tabs, content) and chat turns |
| `p-2` / `px-2` | 8px | inside every button and row |
| `p-1` | 4px | inside menus and popovers |
| `p-4` | 16px | dialogs |

Radii: `rounded-sm` 4px (24px controls), `rounded-md` and `rounded-lg` 6px (controls, rows, inputs, tags), `rounded-xl` 10px (menus, popovers, tooltips), `rounded-2xl` 16px (dialogs, cards), `rounded-full` (avatars, dots, round composer buttons). Shadows: `shadow-subtle` (a control raised off its track), `shadow-medium` (menus, popovers), `shadow-overlay` (dialogs), `shadow-ambient` (the composer), `shadow-card`. Z-index: `--z-dropdown`, `--z-toast`, `--z-modal`, `--z-popover`, `--z-tooltip`, `--z-takeover`, `--z-shell-gate`, never a raw number.

Icons are 16px (`size-4` or `size-[16px]`) in `--text-icon` with an 8px (`gap-2`) gap to their label; 14px (`size-[14px]`) inside a 24px control or a badge. Equal height and width is `size-*`, never `h-N w-N`.

## States

| State | Look |
|---|---|
| Hover | the background takes `--surface-hover` (`tint-hover` over an opaque fill); text and icon ink stay put |
| Selected / open | `--surface-active` (`Chip active`, `tint-active`), held through hover |
| Focus | one keyboard ring on every button-like control (chips, buttons, tabs, segments, rows): `focusRingClass` (2px `--brand-blue`, inset), or `focusRingOutsetClass` on a switch, checkbox or slider thumb. emcn components apply it; a hand-rolled control imports it. Text fields show no ring: the caret marks focus |
| Disabled | `opacity-50` with `cursor-not-allowed`, applied by the component. Never a page-level opacity |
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

Never write an arbitrary weight (`font-[380]`, `font-[450]`, …) or a `--font-weight-*` variable, and never set `fontWeight` in an inline `style`: values clustered between the three steps do not read as hierarchy. Off-scale values are acceptable only where the design system cannot reach — react-email templates, which email clients render without CSS variables.

Headings inherit their weight. Tailwind preflight resets `h1`–`h6` to `font-weight: inherit`, so an `<h1>` is 400 unless you say otherwise — that is the intended look, not a bug to patch.

## Color Tokens

Two text inks and one icon ink: body `--text-primary` (`--text-body` is the same value) for values, labels, row titles and headings; muted `--text-muted` for placeholders, descriptions, section headers, timestamps and a row's detail line (`--text-secondary`, `--text-tertiary` and `--text-subtle` resolve to the muted ink: write `--text-muted` in new code); icons `--text-icon`; text on a primary fill `--text-inverse`.

Surfaces: page `--bg`; resting tint (tags, cards, inputs) `--surface-5` light / `--surface-4` dark; popups (menus, popovers, dialogs, toasts) `--surface-popup`; primary fill `--surface-primary` / `--surface-primary-hover`; hover `--surface-hover` and selected `--surface-active` (translucent, so they show on a tinted card). Lines `--border` only (`--border-1` and `--border-muted` are legacy aliases resolving to it). Accent, links, unread dot, focus and progress `--brand-blue` (`--brand-accent`, `--success` and `--text-success` are the same blue outside the workflow canvas); `--selection` stays the interactive highlight. Error `--text-error`, warning `--warning`. Status tints come from `Badge` and the `--badge-*` families, never a hand-picked colour. A switch's off track is `--switch-unchecked`, its on track `--switch-checked`. A solid destructive fill is `--destructive-fill`.

## Exemptions

Only these surfaces keep their own palette:

- **The workflow canvas** (`.workflow-container`, `.preview-mode`, `.workflow-palette`) keeps its legacy palette, scoped in `globals.css`.
- **Auth pages** use `@sim/auth-ui`, a separate package that never imports emcn or app tokens. They follow Paper's Auth file and its Auth Light/Dark design systems, light and dark (the dark block keys off `html.dark`, so auth segments are not forced light in `ThemeProvider`). Style them only with the `--auth-*` tokens in `packages/auth-ui/src/styles.module.css` and the `au:` utilities: 32px controls with 8px radius and 13px/400 labels, a 24px/500 title, the primary action in the body ink (80% black light, `#e6e6e6` dark), secondary actions with a 12% border, provider buttons (`variant='provider'`) with a 6% border, a keyboard ring of 2px `--auth-focus` (30% ink light, `#8abeff` dark), no ring on text fields or code slots (the caret marks focus), a hover border on inputs, and 40% opacity for disabled. Loading shows the animated `Loader` or an empty shell, never a skeleton.
- **react-email templates** keep inline values, since email clients render no CSS variables.

### Line weight

Neutral border geometry comes from `--border-width`: `1px` by default, dropping to `0.5px` under `@media (min-resolution: 2dppx)` so hidpi displays get a true hairline. Tailwind's `border*` and `divide-*` utilities resolve through it, as do `h-px`/`w-px` — the `px` key is overridden on **`spacing`**, not on `width`/`height`, so a hairline and the `-right-px`/`inset-px` offsets that position it stay in agreement.

**Tune line weight on `--border`, never on `--border-width`.** Browsers floor a border to whole device pixels, so on a 2dppx display every value in `(0, 1px)` collapses to the same single-pixel hairline and the next drawable step is a full `1px` — double. Width has exactly one usable position; perceived weight is a color property. Light mode gains weight by darkening `--border`, dark mode by lightening it.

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

- **Field row** = `ChipModalField`: label↔control `gap-[9px]`, field gutter `px-2` (`px-0` when `flush`). Title = `Label` at `text-sm` (14px), primary ink, normal weight; hint/error at `text-caption` (12px).
- **Modal body** (`ChipModalBody`): `gap-4` between fields, padding `px-2 pt-4 pb-4.5`.
- **Header/footer**: horizontal gutter `px-4` (header `pt-4`; footer `px-4 pt-2 pb-2` on the popup surface).
- **Every body field MUST be a `ChipModalField`** — NEVER hand-roll a field row (raw `<div>` + hand-rolled `<p>`/`<label>` title + bare `ChipInput`/`ChipTextarea`). WHY: body `px-2` + field `px-2` = effective `px-4`, exactly matching the `px-4` header/footer. A hand-rolled row skips the field gutter, sits at `px-2`, and is visibly misaligned. Inline errors go through the `error` prop, not a hand-rolled `<p>`.
- **Uncovered controls** (`ChipCombobox`, `ChipDropdown`, `ChipDatePicker`, `ChipTimePicker`, `ChipButtonGroup`, arbitrary JSX) → `ChipModalField type='custom'` with a `title`. It still applies the `px-2` gutter and renders the canonical `Label`, so it stays aligned. Never drop such a control into a raw `<div>`, and never add a body-level wrapper `<div>` with a custom `gap-*` that fights `gap-4`.
- **Page section rhythm** (integrations/skills/settings): muted `text-sm` label, the body 8px below it, no divider; sections stacked `gap-8` (the platform's 32px block gap). Reuse `SettingsSection` (`app/workspace/[workspaceId]/settings/components/settings-section/settings-section.tsx`) rather than re-deriving it.

When a standalone labeled field outside a `ChipModal` needs the same look (e.g. `SkillImport`), match the field rhythm by hand: `flex flex-col gap-[9px]`, muted label, `ChipInput`/`ChipTextarea` control, `text-caption` error below.
