/**
 * Shared sidebar spacing tokens.
 *
 * Apply these Tailwind class names so the sidebar and its related surfaces stay
 * visually aligned. When the sidebar rhythm changes, update these values and every
 * consumer follows.
 */

/** Vertical gap between sibling sidebar sections (20px). */
export const SIDEBAR_SECTION_GAP_CLASS = 'mt-5'

/** Vertical gap between items within a sidebar section (2px). */
export const SIDEBAR_ITEM_GAP_CLASS = 'gap-0.5'

/**
 * Halves of {@link SIDEBAR_SECTION_GAP_CLASS} at the scroll region's edges: the
 * block above carries the top half, the block below carries the bottom half, so
 * the first section header is spaced from the pinned nav exactly like every other
 * section boundary. The scroll region carries BOTH — the bottom half under the
 * pinned nav and the top half above the footer — as its own padding, so rows
 * scroll through the gap beneath the edge fade rather than stopping short of it.
 * Keep both in step with the section gap.
 */
export const SIDEBAR_EDGE_PAD_ABOVE_CLASS = 'pb-2.5'
export const SIDEBAR_EDGE_PAD_BELOW_CLASS = 'pt-2.5'

/**
 * Rail-chip geometry for the collapsed sidebar, gated by the `group/rail`
 * marker on the sidebar `aside` (the hover-peek card drops `data-collapsed`,
 * so peeked rows stay expanded). Collapses a full-width row to the natural
 * icon-only chip — 32px, the chip's own `px-2` + 16px glyph, matching the
 * header's Search/Collapse pills. Only the WIDTH is overridden: the rail is
 * 48px precisely so that the plain 8px item gutter centers the chip
 * ((48 − 32) / 2 = 8) and puts the glyph (24px in) on the rail's midline —
 * the same 24px column the expanded rows use, so NOTHING moves on toggle.
 * At the previous 51px rail those goals were mutually exclusive by 1.5px
 * (rail midline 25.5 vs glyph column 24), which produced either a
 * left-biased rail or a drift on toggle; keep the rail width and this chip
 * width commensurate (rail = chip + 2 × gutter) if either ever changes.
 * The width applies in one frame, in step with the rail itself.
 */
export const SIDEBAR_RAIL_CHIP_CLASS = 'group-data-[collapsed]/rail:w-8'

/**
 * Inline padding of the expanded sidebar's top and bottom rows (Search and
 * Collapse, Help), putting their trailing glyph in the column of the rows'
 * `SidebarRowAction`. Rows end their content 8px inside the list's 8px
 * gutter, and the action centres its glyph in 24px there, so the glyph ends 20px
 * from the sidebar's edge. A 32px icon chip draws its glyph 8px in, so the row
 * takes 12px on the right (12 + 8 = 20). On a touch phone both grow to centred
 * 44px targets, and 16px puts the chip's box exactly on the action's. The
 * collapsed rail keeps plain `px-2`, which centres its chips.
 */
export const SIDEBAR_EDGE_ROW_INSET_CLASS = 'pl-2 pr-3 max-md:pointer-coarse:pr-4'

/** Disables sidebar motion, including flyouts that portal outside the sidebar shell. */
export const SIDEBAR_NO_MOTION_CLASS =
  'animate-none! transition-none! [&_*]:animate-none! [&_*]:transition-none!'

/** Window event that asks the sidebar to scroll a workflow or folder row into view. */
export const SIDEBAR_SCROLL_EVENT = 'sidebar-scroll-to-item'
