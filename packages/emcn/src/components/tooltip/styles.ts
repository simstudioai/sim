/** Canonical maximum width shared by standard and interactive tooltip surfaces. */
export const TOOLTIP_MAX_WIDTH_PX = 280

/**
 * Canonical platform tooltip chrome, without positioning or content padding: 12/16
 * caption in the tooltip ink on the dark tooltip surface, an item's 6px radius. Forced colours
 * drop the shadow, so the surface draws a system-colour edge there.
 */
export const TOOLTIP_SURFACE_CLASS =
  'w-fit max-w-[min(17.5rem,calc(100vw-2rem))] rounded-md bg-[var(--tooltip-bg)] text-[var(--tooltip-text)] text-caption leading-4 shadow-tooltip forced-colors:border forced-colors:border-[CanvasText]'

/**
 * A tooltip-shaped popover that holds rich content (code, links, lists): the light popup surface,
 * so content styled for the page stays readable.
 */
export const TOOLTIP_PANEL_SURFACE_CLASS =
  'w-fit max-w-[min(17.5rem,calc(100vw-2rem))] rounded-xl border border-[var(--border-control)] bg-[var(--surface-popup)] text-[var(--text-body)] text-caption shadow-medium'
