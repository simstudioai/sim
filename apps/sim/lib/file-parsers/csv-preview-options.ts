import type { Options } from 'csv-parse'

/**
 * The `csv-parse` options both CSV previews read a file with: the one streamed
 * from storage on the server and the one parsed in the browser from content
 * already loaded. Sharing them keeps the two from drifting apart, so a quoted
 * field with a newline or delimiter reads the same either way. Client-safe.
 *
 * Only the space before a field is trimmed, which a quoted field after `, `
 * needs. Not the space after one: with `trim` or `rtrim`, text after a closing
 * quote (`"x"y`) is an error, and skipping that record also ends the parse, so
 * every row below it would vanish.
 */
export const CSV_PREVIEW_PARSE_OPTIONS = {
  columns: false,
  skip_empty_lines: true,
  ltrim: true,
  relax_column_count: true,
  relax_quotes: true,
  skip_records_with_error: true,
  cast: false,
  bom: true,
} as const satisfies Options
