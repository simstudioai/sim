/**
 * The quiet tint fill (`--surface-tint`: `--surface-5` light, `--surface-4` dark), surface
 * only: a segmented control's track, a source chip, a `mono` badge and the browser's address
 * (`ChipInput shape='pill'`).
 */
export const chipFilledFillTokens = 'bg-[var(--surface-tint)]'
/**
 * A field's fill: the reading surface (white light, `#1c1c1c` dark). The `filled`
 * chip variant (dropdown and date triggers) uses it alone; the trigger adds the
 * control edge through `TRIGGER_BORDER_CLASS`.
 */
export const chipFieldFillTokens = 'bg-[var(--surface-2)]'
/**
 * A field's surface WITH its control edge (`--border-control`), for chip FIELDS
 * ({@link ChipInput}, {@link ChipTextarea}).
 */
const chipFieldSurfaceTokens = `border border-[var(--border-control)] ${chipFieldFillTokens}`
/**
 * The primary chip fill at rest — the solid `--surface-primary` ink with inverse
 * text; the token mirrors itself in dark mode. `chipVariants`' `primary` variant
 * composes this with its hover state; static chip-aligned highlights (e.g.
 * calendar day-number pills) use it directly. Like every token in this module,
 * never re-derive the literal.
 */
export const chipPrimaryFillTokens = 'bg-[var(--surface-primary)] text-[var(--text-inverse)]'
/**
 * The one keyboard focus ring: a 2px `--focus-ring` outline (46% ink light, the
 * accent dark) drawn inside the control's box, shown only for keyboard focus.
 * Every button-like control (Chip, Button, tabs, segments, rows, a badge's remove
 * button) uses it; text fields mark focus with their caret instead.
 */
export const focusRingClass =
  'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--focus-ring)]'
/**
 * Repaints {@link focusRingClass} in `--text-inverse` on a control filled with the
 * primary or destructive ink. The ring is drawn inside the box, on the fill, where the
 * usual `--focus-ring` falls under 3:1; the inverse ink is the fill's own text colour.
 */
export const focusRingOnFillClass = '[--focus-ring:var(--text-inverse)]'
/**
 * {@link focusRingClass} drawn outside the box, for controls too small to hold an
 * inset ring: a switch, a checkbox, a slider thumb, an inline info glyph.
 *
 * The ring reaches 4px past the box, so `scroll-m-2` keeps that much room when
 * keyboard focus scrolls the control into view; without it a control at the edge
 * of a scroll container lands flush with the edge and its ring is clipped.
 */
export const focusRingOutsetClass =
  'scroll-m-2 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--focus-ring)]'
/**
 * The one inline text link: a link inside running text, a caption, a table cell or a chat reply
 * (`.sim-prose a` paints the same look). `--brand-blue` ink, underlined on hover, with the
 * {@link focusRingOutsetClass} ring so the ring never sits on the glyphs. Buttons that read as
 * a link in a sentence ("Reset", "Cancel") use it too. `check:source-conventions` refuses a
 * hand-written `underline` in app code.
 */
export const textLinkClass = `rounded-sm text-[var(--brand-blue)] underline-offset-2 hover-hover:underline ${focusRingOutsetClass}`
/**
 * A row's title that opens its page (a member's name, a workflow in a list): it keeps the row's
 * ink and underlines on hover and keyboard focus. Text inside a sentence is {@link textLinkClass}.
 */
export const titleLinkClass = 'underline-offset-2 focus-visible:underline hover-hover:underline'
/**
 * The selected state under `forced-colors: active` (Windows high contrast). The OS
 * drops box-shadows and background images and repaints author colours, so a
 * selection drawn as a fill alone vanishes. This repaints it in the system
 * `Highlight` pair, the way native lists mark selection. The element opts out of
 * forced colours so every descendant takes `HighlightText` instead of a forced
 * `CanvasText` that can be unreadable on `Highlight`, and its keyboard ring is
 * set to `HighlightText` because opting out also stops the OS recolouring it.
 * The fill and ink are `!important` so a consumer's `hover:…!` surface cannot
 * paint over them. Selected rows, the current nav item, the active tab and the
 * chosen segment all compose it.
 */
export const forcedColorsSelectedClass =
  'forced-colors:forced-color-adjust-none forced-colors:bg-[Highlight]! forced-colors:text-[HighlightText]! forced-colors:outline-[HighlightText] forced-colors:**:text-[HighlightText]!'
/**
 * A real 1px `ButtonText` border under `forced-colors: active`, for a control whose
 * edge is otherwise a fill or a box-shadow (both dropped there): solid primary and
 * destructive buttons, the raised `border-shadow` chip, a slider track.
 */
export const forcedColorsEdgeClass = 'forced-colors:border forced-colors:border-[ButtonText]'
/**
 * A list's keyboard cursor (the highlighted menu or combobox row) under
 * `forced-colors: active`: a 2px inset `Highlight` outline, so it reads as focus
 * and stays distinct from the {@link forcedColorsSelectedClass} fill.
 */
export const forcedColorsCursorClass =
  'forced-colors:outline-2 forced-colors:outline-solid forced-colors:-outline-offset-2 forced-colors:outline-[Highlight]'
/**
 * A text field's outline: none at rest, and under `forced-colors: active` a 2px inset
 * `Highlight` outline while focused. Tailwind's `outline-hidden` draws a transparent 2px
 * outline that forced colours paint as a permanent second ring, so fields use this instead.
 */
export const fieldOutlineClass =
  'outline-none forced-colors:focus-visible:outline-2 forced-colors:focus-visible:outline-solid forced-colors:focus-visible:-outline-offset-2 forced-colors:focus-visible:outline-[Highlight]'
/** The default chip corner radius, the control's 8px. `chipVariants`' `shape: 'round'` swaps it for `rounded-full`. */
export const chipRadiusClass = 'rounded-lg'
/** The field surface shared by the chip text fields ({@link ChipInput}, {@link ChipTextarea}) — aligned with `Chip` / `ChipDropdown`. */
export const chipFieldSurfaceClass = `${chipRadiusClass} ${chipFieldSurfaceTokens} transition-colors`
/**
 * The raised "border + drop shadow" ring of the `border-shadow` chip variant: the
 * control edge drawn as a ring (so it follows `--border-width` and `--border-control`) plus
 * the `--shadow-subtle` lift, in both light and dark. Single source for the
 * variant ({@link chipVariants}), the chosen segment of a segmented control, and
 * any non-chip surface that must read as the same raised card — compose it with
 * `rounded-lg` + a fill rather than re-deriving the shadow literal. Forced colours
 * drop box-shadows, so there it becomes a real 1px `ButtonText` border.
 */
export const chipBorderShadowRing = `shadow-[0_0_0_var(--border-width)_var(--border-control),var(--shadow-subtle)] ${forcedColorsEdgeClass}`
/**
 * Typography shared by the chip text fields — normal weight, `--text-body`, muted
 * placeholder, no focus outline.
 *
 * `[letter-spacing:inherit]` undoes the UA stylesheet, which pins form controls to
 * `letter-spacing: normal`. Without it a chip field's text tracks differently from
 * the labels around it, and any transparent-field-over-mirror overlay diverges from
 * its mirror by the inherited tracking on every character — so the caret drifts
 * further from the visible text the longer the value. Matches `Input`/`Textarea`.
 */
export const chipFieldTextClass = `text-[var(--text-body)] text-sm [letter-spacing:inherit] ${fieldOutlineClass} placeholder:text-[var(--text-muted)] max-md:pointer-coarse:text-md`

/**
 * Icon↔label gap of the canonical chip-content row (6px) — the icon↔label pair
 * inside a chip pill. Single source for `chipVariants`' base gap and for any non-chip
 * surface that must visually match chip content (e.g. resource table cells).
 * Like every token in this module, never re-derive the literal; import it.
 */
export const chipContentGap = 'gap-1.5'

/**
 * Chip pill geometry minus its corner radius — height, centering, gap, padding,
 * text size. The height is 30px unless a surface sets `--chip-height` (the settings column sets
 * 32px, the settings control). `chipVariants` composes this with its `shape` variant so a raw
 * (non-`cn`) consumer never emits two competing radii; everything else reads
 * {@link chipGeometryClass}, which adds the default radius back.
 */
export const chipGeometryUnroundedClass = `h-[var(--chip-height,30px)] items-center ${chipContentGap} px-2 text-left text-sm`
/**
 * Chip pill geometry — height, centering, gap, radius, padding, text size — with
 * NO interactivity (no `cursor-pointer`, no hover). `chipVariants` composes this
 * for its base; static, chip-aligned surfaces (e.g. the resource header's
 * current-location label or a non-navigable breadcrumb) reuse it directly to
 * match a chip's shape without inheriting its hover.
 */
export const chipGeometryClass = `${chipGeometryUnroundedClass} ${chipRadiusClass}`
/** Chip-content icon (non-inverse): 16px, non-shrinking, `--text-icon`. Inverse chip variants override the color to `currentColor`. */
export const chipContentIconClass = 'size-4 shrink-0 text-[var(--text-icon)]'
/** Fade-free single-line fallback for rich chip content. Plain text labels should render through `OverflowText`. */
export const chipContentLabelClass =
  'min-w-0 overflow-hidden text-clip whitespace-nowrap text-[var(--text-body)] text-sm'

/**
 * The two row surfaces. Mutually exclusive — a row paints one OR the other,
 * never both, so a selected row holds its surface through hover.
 *
 * Hover is never `--surface-active` (a hovered row would look selected, so a list
 * would show two selections), and active never brightens on hover (it would read
 * as the selection changing under the cursor). `chipVariants` wires this for pills;
 * hand-rolled rows import these rather than restating the literals.
 */
export const chipHoverSurfaceClass = 'hover-hover:bg-[var(--surface-hover)]'
/** @see {@link chipHoverSurfaceClass} — the selected half of the same pair, `Highlight` in forced colours. */
export const chipActiveSurfaceClass = `bg-[var(--surface-active)] ${forcedColorsSelectedClass}`
/**
 * An open row that is not a selection (an expanded log entry): the active fill, without the
 * forced-colours `Highlight`, which would mark the whole open row and its details as selected.
 */
export const chipOpenSurfaceClass = 'bg-[var(--surface-active)]'
/**
 * The third row surface: a drag is over this row and releasing would file into it.
 *
 * Neutral by design — hue is not how this app signals "release here"; the workflow sidebar's
 * own drop affordance is a `--text-subtle` tint. Drawn inside the element's own box so the ring
 * never overlaps its neighbours. Hand-rolled rows and breadcrumb crumbs import this rather than
 * restating the literal, so every drop destination reads identically.
 *
 * Fills to `--surface-active`, the same weight as a selected row, and leans on the ring to tell
 * the two apart. Not `--surface-4`: that is the button-base token, and in light mode it is
 * *lighter* than `--surface-hover`, so the row under the cursor read weaker the moment it became
 * a drop target — the strongest state painting the faintest fill.
 */
export const chipDropTargetSurfaceClass = `${chipActiveSurfaceClass} outline outline-1 outline-[var(--text-subtle)] outline-offset-[-1px]`
/**
 * The disclosure chevron's chrome: 14px at `--text-icon`, turning in 150ms, a quick acknowledgement
 * of the click whatever the body below does (most bodies appear at once; `ExpandableContent` grows
 * over 300ms), and still under reduced motion. Opacity is in the property list for the consumers
 * that also fade the chevron in.
 *
 * A disclosure renders `DisclosureChevron`, which owns the one motion (right while collapsed, down
 * while expanded). The class alone is for a chevron that is not a disclosure but sits beside one.
 */
export const disclosureChevronClass =
  'size-3.5 shrink-0 text-[var(--text-icon)] transition-[opacity,transform] duration-150 motion-reduce:transition-none'
/**
 * A control's state transition: `transition-colors`' properties plus `scale`, so a control that
 * takes {@link pressScaleClass} eases into and out of the press. `Chip` and `Button` use it.
 */
export const controlTransitionClass =
  'transition-[color,background-color,border-color,outline-color,text-decoration-color,fill,stroke,scale]'

/**
 * Press feedback for a filled or bordered action: it sinks to 97% while held, so a click visibly
 * lands. Never while disabled, and not at all under reduced motion. Only for a control with its own
 * shape (a primary, destructive or bordered button); a bare chip, a full-width row and a menu row
 * answer with their tint. The element's transition list must include `scale`
 * ({@link controlTransitionClass}). `check:source-conventions` keeps `active:scale-` to emcn.
 */
export const pressScaleClass = 'motion-safe:active:not-disabled:not-aria-disabled:scale-97'

/** The 16px square a chip-row icon or chevron centers in, so every row's label starts on the same baseline. */
export const chipIconSlotClass = 'inline-flex size-4 shrink-0 items-center justify-center'
/**
 * Force-sizes a PRE-RENDERED icon node (`<svg>`/`<img>`/`<span>` avatar) to the
 * 16px icon standard + `--text-icon` color — regardless of the size the
 * consumer passed — so every table-row icon across every consumer matches the
 * chip-pill icon.
 * Element-type child selectors out-specify the node's own `size-*`, so it wins
 * without editing any consumer cell builder.
 *
 * This token serves resource-table ROW CELLS, not chip content itself. It lives
 * in this module deliberately: the same cell builders compose it with
 * {@link chipContentGap} to keep table cells visually aligned with chip
 * content, and this module is the single home for that shared icon/label
 * chrome — do not relocate it to a table-specific module.
 */
export const cellIconNodeClass =
  'inline-flex shrink-0 items-center text-[var(--text-icon)] [&>svg]:size-4 [&>img]:size-4 [&>span]:size-4'

/**
 * A destructive action that rests quiet and turns red only on hover: the error tint under
 * `--text-error` ink. `Chip` and `Button` apply it through their `destructiveHover` prop.
 */
export const destructiveHoverClass =
  'hover-hover:bg-error-tint hover-hover:text-[var(--text-error)]'
