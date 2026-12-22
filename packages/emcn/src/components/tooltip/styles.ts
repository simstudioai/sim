/** Canonical maximum width shared by standard and interactive tooltip surfaces. */
export const TOOLTIP_MAX_WIDTH_PX = 256

/** Canonical platform tooltip chrome, without positioning or content padding: white text on the dark tooltip ink. */
export const TOOLTIP_SURFACE_CLASS =
  'w-fit max-w-[min(16rem,calc(100vw-2rem))] rounded-xl bg-[var(--tooltip-bg)] text-[var(--white)] text-caption shadow-medium'

/**
 * A tooltip-shaped popover that holds rich content (code, links, lists): the light popup surface,
 * so content styled for the page stays readable.
 */
export const TOOLTIP_PANEL_SURFACE_CLASS =
  'w-fit max-w-[min(16rem,calc(100vw-2rem))] rounded-xl border border-[var(--border)] bg-[var(--surface-popup)] text-[var(--text-body)] text-caption shadow-medium'
