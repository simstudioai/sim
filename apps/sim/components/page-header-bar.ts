/**
 * Top padding for a bar sitting at the very top of the workspace content pane.
 *
 * Folds in `--workspace-content-title-bar-inset`, the height that pane must leave
 * clear for the desktop shell's inset title bar. That variable is `0px` everywhere
 * except the macOS desktop app with the sidebar collapsed — the one arrangement where
 * the pane, rather than the sidebar, sits beneath the traffic lights and the sidebar
 * expander. Without it a top bar draws underneath both, which hides its controls and
 * can leave them unclickable.
 *
 * Compose this rather than writing `pt-[8.5px]`, so the lane math stays in one place.
 */
const TITLE_BAR_LANE_PT = 'pt-[calc(8.5px+var(--workspace-content-title-bar-inset))]'

/**
 * At tablet width the workspace chrome overlays its navigation toggle on this bar's start
 * rather than giving it a row of its own: `page-header-bar` is the hook the chrome finds the bar
 * by, and while the chrome is the `navigation-overlay` group the bar clears the toggle. Important,
 * because a bar's own `md:` gutter would otherwise win.
 */
const NAVIGATION_TOGGLE_RESERVE =
  'page-header-bar md:max-lg:group-has-[.page-header-bar]/navigation-overlay:pl-[var(--mobile-navigation-reserve)]!'

/**
 * The top-of-page header bar worn by the surfaces that put a back chip, tab switcher,
 * or page actions above their content.
 *
 * Single source of truth for this geometry — never re-derive it per page.
 */
export const PAGE_HEADER_BAR = `${NAVIGATION_TOGGLE_RESERVE} flex shrink-0 flex-wrap items-center gap-y-2 bg-[var(--bg)] px-4 ${TITLE_BAR_LANE_PT} pb-[8.5px] md:flex-nowrap`

/**
 * The right-hand action cluster inside a top bar. Every header — settings,
 * credential detail, `Resource` pages, the integrations tab strip — wears this,
 * so a chip row is the same height and rhythm wherever it appears.
 *
 * Single source of truth: never re-derive `h-7.5`/`gap-1` per header.
 */
export const HEADER_ACTION_CLUSTER =
  'flex min-h-7.5 flex-wrap items-center justify-end gap-1 md:h-7.5 md:flex-nowrap'
