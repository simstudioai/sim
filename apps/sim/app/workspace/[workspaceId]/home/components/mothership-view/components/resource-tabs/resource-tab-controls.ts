export const RESOURCE_TAB_ICON_CLASS = 'size-4 text-[var(--text-icon)]'

/** Shared geometry for the resource header and controls positioned over it. */
export const RESOURCE_HEADER_CLASSES = {
  layout:
    '[--resource-header-controls-height:46px] [--resource-header-end-inset:8px] [--resource-header-fixed-reserve:40px] [--resource-header-toggle-hit-size:40px] [--resource-header-toggle-size:30px] max-md:[--resource-header-controls-height:44px] max-md:[--resource-header-toggle-hit-size:44px]',
  /**
   * Drives the tab strip from this header's own tokens rather than restating the
   * strip's defaults, so the height the overlaid controls below are positioned
   * against and the height the strip renders at cannot drift apart. Set on the
   * strip itself, not an ancestor — the browser and terminal strips nested in
   * this panel keep their own geometry.
   *
   * The strip draws no bottom rule (`dividers={false}`), so its box is exactly
   * the controls height the overlaid toggle centres in. The band matches the
   * 30px collapse toggle, so tabs, actions and the toggle share one row.
   *
   * The strip sizes tabs from the available width, including the space taken
   * by header actions, and scrolls once every tab reaches its minimum width.
   */
  stripGeometry:
    '[--tab-strip-height:var(--resource-header-controls-height)] [--tab-strip-band:30px] [--tab-strip-inline-start:var(--resource-header-end-inset)] [--tab-strip-inline-end:var(--resource-header-fixed-reserve)] [--tab-strip-max-tab-width:240px]',
  /**
   * Centred, matching the `floating` strip: its tabs and controls sit centred in
   * the header band rather than hanging from the top, so an overlaid control has
   * to centre too or it lands a pixel below the row it belongs to.
   */
  overlay: 'absolute top-0 flex h-[var(--resource-header-controls-height)] items-center',
  content:
    'flex h-[var(--resource-header-controls-height)] shrink-0 items-center gap-1 pl-4 pr-[var(--resource-header-fixed-reserve)]',
  endPosition: 'right-[var(--resource-header-end-inset)]',
  /**
   * Clears the collapse toggle's 40px hit target so adjacent controls never
   * compete for the same pointer area. The visible toggle remains 30px.
   */
  adjacentEndPosition:
    'right-[calc(var(--resource-header-end-inset)_+_var(--resource-header-toggle-hit-size)_+_1px)]',
} as const
