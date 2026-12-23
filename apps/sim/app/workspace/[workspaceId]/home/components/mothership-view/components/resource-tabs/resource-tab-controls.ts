export const RESOURCE_TAB_ICON_CLASS = 'size-4 text-[var(--text-icon)]'

/** Shared geometry for the resource header and controls positioned over it. */
export const RESOURCE_HEADER_CLASSES = {
  /**
   * The end reserve is the toggle's inset plus its hit area plus a 2px gap, so
   * nothing in the header ever sits under the toggle's pointer target. A fine
   * pointer hits a 30px target around the 28px icon button (8 + 30 + 2 = 40px);
   * a touch pointer keeps a larger target and a wider reserve.
   */
  layout:
    '[--resource-header-controls-height:48px] [--resource-header-end-inset:8px] [--resource-header-fixed-reserve:40px] [--resource-header-toggle-hit-size:30px] md:pointer-coarse:[--resource-header-toggle-hit-size:40px] md:pointer-coarse:[--resource-header-fixed-reserve:52px] max-md:[--resource-header-controls-height:44px] max-md:[--resource-header-fixed-reserve:52px] max-md:[--resource-header-toggle-hit-size:44px]',
  /**
   * Drives the tab strip from this header's own tokens rather than restating the
   * strip's defaults, so the height the overlaid controls below are positioned
   * against and the height the strip renders at cannot drift apart. Set on the
   * strip itself, not an ancestor — the browser and terminal strips nested in
   * this panel keep their own geometry.
   *
   * The strip draws no bottom rule (`dividers={false}`), so its box is exactly
   * the header height the chat's opener centres in. The 32px band is the panel
   * tab's height, centred in the 48px header (Paper's panel header), with the
   * panel's expand and close ending the row. Its start follows
   * `--resource-panel-inline-start` where an expanded panel sets it.
   *
   * The strip sizes tabs from the available width, including the space taken
   * by header actions, and scrolls once every tab reaches its minimum width.
   */
  stripGeometry:
    '[--tab-strip-height:var(--resource-header-controls-height)] [--tab-strip-band:32px] [--tab-strip-inline-start:var(--resource-panel-inline-start,var(--resource-header-end-inset))] [--tab-strip-inline-end:var(--resource-header-end-inset)] [--tab-strip-max-tab-width:240px]',
  /**
   * Centred, matching the `floating` strip: its tabs and controls sit centred in
   * the header band rather than hanging from the top, so an overlaid control has
   * to centre too or it lands a pixel below the row it belongs to.
   */
  overlay: 'absolute top-0 flex h-[var(--resource-header-controls-height)] items-center',
  /** Below desktop width a chat's start clears the navigation toggle the workspace chrome overlays there. */
  content:
    'flex h-[var(--resource-header-controls-height)] shrink-0 items-center gap-1 pl-4 pr-[var(--resource-header-fixed-reserve)] max-lg:pl-[var(--mobile-navigation-reserve,1rem)]',
  endPosition: 'right-[var(--resource-header-end-inset)]',
  /** Sits at the end reserve, clear of the panel opener's hit target on every pointer. */
  adjacentEndPosition: 'right-[var(--resource-header-fixed-reserve)]',
} as const
