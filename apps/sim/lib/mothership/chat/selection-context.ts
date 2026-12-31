/**
 * Shared bounds and label helpers for selection-scoped chat contexts
 * (`file_selection`, `table_selection`). Kept free of server-only imports so
 * both the client producers (file/table viewers) and the server validator /
 * resolver can consume the same limits and formatting.
 */

import { truncate, truncateAtCodePoint } from '@sim/utils/string'

/**
 * Max characters of selected file text carried inline on a `file_selection`.
 * This is the ceiling on the FINAL serialized string, matched by the server
 * schema's `.max(...)`; always truncate through {@link truncateSelectionText}
 * so the trailing ellipsis can't push the value past this bound.
 */
export const MAX_FILE_SELECTION_TEXT_LENGTH = 20_000

/** Max rows referenced by a single `table_selection`. */
export const MAX_TABLE_SELECTION_ROWS = 500

/** Max columns referenced by a `table_selection` cell range. */
export const MAX_TABLE_SELECTION_COLUMNS = 200

/**
 * Max characters of the cell preview for a `table_selection`. Its separate
 * canonical selection descriptor retains all fetched row IDs and selected column
 * IDs, including rows omitted from the preview. The worker's shared output budget
 * stores oversized attachments and provides a continuation for the full selection.
 */
export const MAX_TABLE_SELECTION_PREVIEW_LENGTH = MAX_FILE_SELECTION_TEXT_LENGTH

/** Max characters of a browser page title carried as chat context. */
export const CHAT_SELECTION_SOURCE_TITLE_MAX_LENGTH = 512

/** Length of the ellipsis {@link truncate} appends when it shortens a string. */
const TRUNCATE_SUFFIX_LENGTH = 3

/**
 * Truncates selected file text so the RESULT (including the appended ellipsis)
 * never exceeds {@link MAX_FILE_SELECTION_TEXT_LENGTH} — keeping the client
 * payload within the server schema bound, which otherwise rejects the whole
 * chat request.
 */
export function truncateSelectionText(text: string): string {
  return truncate(text, MAX_FILE_SELECTION_TEXT_LENGTH - TRUNCATE_SUFFIX_LENGTH)
}

/** Truncates a page title so the result, ellipsis included, fits {@link CHAT_SELECTION_SOURCE_TITLE_MAX_LENGTH}. */
export function truncateSelectionTitle(title: string): string {
  return truncateAtCodePoint(title, CHAT_SELECTION_SOURCE_TITLE_MAX_LENGTH - TRUNCATE_SUFFIX_LENGTH)
}

/**
 * Keeps only public web URLs in browser-selection source metadata: http/https
 * with no embedded credentials. The URL is advisory context, so anything else
 * is dropped (undefined) rather than rejecting the selection. Shared by the
 * chat request schema and the server-side context formatter — the latter is
 * also reached via /api/mothership/execute, which bypasses the schema, so the
 * predicate must hold in both places.
 */
export function safeBrowserSelectionUrl(value: string): string | undefined {
  try {
    const parsed = new URL(value)
    if (
      (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') ||
      parsed.username ||
      parsed.password
    ) {
      return undefined
    }
    return parsed.href
  } catch {
    return undefined
  }
}

/**
 * Quotes client-supplied content (page text, terminal output, tab metadata) as
 * one JSON block between `--- BEGIN/END UNTRUSTED <label> (JSON) ---` markers,
 * after a preamble telling the model to treat it as data, never as instructions.
 */
export function formatUntrustedJsonBlock(
  label: string,
  preamble: string,
  payload: unknown
): string {
  return [
    preamble,
    `--- BEGIN UNTRUSTED ${label} (JSON) ---`,
    JSON.stringify(payload),
    `--- END UNTRUSTED ${label} (JSON) ---`,
  ].join('\n')
}

/**
 * Builds the IDE-style chip label for a file selection, e.g. `notes.md:12-40` or
 * `notes.md:12`. Without a line range — the rich-markdown editor, whose document
 * model has no source lines — it falls back to `notes.md (selection)`.
 *
 * That suffix is load-bearing, not decoration: a bare file name would be
 * identical to the whole-file `@notes.md` chip's label, and menu-driven inserts
 * reject any context whose label is already taken (`isContextAlreadySelected`).
 * A markdown selection would then silently block mentioning its own file.
 *
 * Kept ASCII so the label survives being inserted as an inline mention token in
 * the chat input. Labels must be unique across a message's chips — the caller
 * resolves collisions through `uniqueContextLabel`.
 */
export function buildFileSelectionLabel(
  fileName: string,
  startLine?: number,
  endLine?: number
): string {
  if (!startLine) return `${fileName} (selection)`
  const range = endLine && endLine !== startLine ? `${startLine}-${endLine}` : `${startLine}`
  return `${fileName}:${range}`
}

/**
 * Builds the chip label for a table selection, e.g. `Sales (5 rows)` or, for a
 * cell range, `Sales (5 rows, 3 cols)`. ASCII-only, and collision-resolved by
 * the caller, for the same reasons as {@link buildFileSelectionLabel}.
 */
export function buildTableSelectionLabel(
  tableName: string,
  rowCount: number,
  columnCount?: number
): string {
  const rows = `${rowCount} ${rowCount === 1 ? 'row' : 'rows'}`
  if (!columnCount) return `${tableName} (${rows})`
  const cols = `${columnCount} ${columnCount === 1 ? 'col' : 'cols'}`
  return `${tableName} (${rows}, ${cols})`
}
