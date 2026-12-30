/**
 * Layout dimension constants.
 *
 * These values must stay in sync with:
 * - `globals.css` (CSS variable defaults)
 * - `layout.tsx` (blocking script validations)
 *
 * @see globals.css for CSS variable definitions
 * @see layout.tsx for pre-hydration script that reads localStorage
 */

/**
 * Inset in pixels between the viewport edge and the content window. Zero: the
 * pane sits flush against the viewport and meets the sidebar on a hairline
 * divider. Kept as a named constant because the panel, terminal, and floating
 * window geometry all measure from it.
 */
export const CONTENT_WINDOW_GAP = 0

/** Sidebar width constraints */
export const SIDEBAR_WIDTH = {
  DEFAULT: 280,
  /** Default and narrowest expanded rail width across every surface. */
  MIN: 280,
  /** Width when sidebar is collapsed to icon-only mode */
  COLLAPSED: 48,
  /**
   * Absolute ceiling on the expanded width. The percentage below already scales
   * the rail with the viewport; this keeps a wide monitor from granting a rail
   * that swallows a third of the page. `getMaxSidebarWidth` combines the two.
   */
  MAX: 400,
  /** Maximum is 30% of viewport (up to `MAX`), enforced dynamically */
  MAX_PERCENTAGE: 0.3,
} as const

/** Right panel width constraints */
export const PANEL_WIDTH = {
  DEFAULT: 320,
  MIN: 290,
  /** Maximum is 40% of viewport, enforced dynamically */
  MAX_PERCENTAGE: 0.4,
} as const

/** Terminal height constraints */
export const TERMINAL_HEIGHT = {
  DEFAULT: 206,
  MIN: 30,
  /** Maximum is 70% of viewport, enforced dynamically */
  MAX_PERCENTAGE: 0.7,
} as const

/** Editor connections section height constraints */
export const EDITOR_CONNECTIONS_HEIGHT = {
  DEFAULT: 172,
  MIN: 30,
  MAX: 300,
} as const

/** Whether the editor's Connections section is dragged down to (within a few px of) its minimum. */
export function isConnectionsCollapsed(height: number): boolean {
  return height <= EDITOR_CONNECTIONS_HEIGHT.MIN + 5
}

/** Output panel (terminal execution results) width constraints */
export const OUTPUT_PANEL_WIDTH = {
  DEFAULT: 560,
  MIN: 280,
} as const

/** Terminal block column width - minimum width for the logs column */
export const TERMINAL_BLOCK_COLUMN_WIDTH = 240 as const
