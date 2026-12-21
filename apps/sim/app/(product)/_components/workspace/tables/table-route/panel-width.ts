/**
 * Where the table's side panels remember their widths. The forms share one key, so a panel that
 * steps from one view to the next (Enrichments, then an enrichment) keeps its width, and the
 * inspectors, which open wider, share another.
 */
export const TABLE_PANEL_WIDTH_KEYS = {
  form: 'sim-platform-table-form-panel-width',
  inspector: 'sim-platform-table-inspector-panel-width',
} as const
