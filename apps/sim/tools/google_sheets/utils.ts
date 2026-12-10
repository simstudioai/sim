import { hexToOpaqueColor } from '@/tools/google_slides/utils'
import type { ToolConfig, ToolOutputProperty } from '@/tools/types'
import { safeUrlPathSegment } from '@/tools/url-path'

type ToolParams = ToolConfig['params']

const VALUE_RENDER_DESCRIPTION =
  '"FORMATTED_VALUE" (default, as displayed), "UNFORMATTED_VALUE" (raw numbers/booleans), or "FORMULA" (formulas instead of results)'

const DATE_TIME_RENDER_DESCRIPTION =
  '"SERIAL_NUMBER" (default, days since 1899-12-30) or "FORMATTED_STRING" (as displayed). Ignored when the value render option is "FORMATTED_VALUE".'

/** Query params `spreadsheets.values.get` / `batchGet` accept for shaping the returned values. */
export const READ_RENDER_PARAMS: ToolParams = {
  majorDimension: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: 'The major dimension of the returned values: "ROWS" (default) or "COLUMNS"',
  },
  valueRenderOption: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: `How values should be rendered: ${VALUE_RENDER_DESCRIPTION}`,
  },
  dateTimeRenderOption: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: `How dates, times, and durations should be rendered: ${DATE_TIME_RENDER_DESCRIPTION}`,
  },
}

/** Params controlling how `updatedData` is rendered when `includeValuesInResponse` is set. */
export const RESPONSE_RENDER_PARAMS: ToolParams = {
  responseValueRenderOption: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: `How values in updatedData should be rendered (only with includeValuesInResponse): ${VALUE_RENDER_DESCRIPTION}`,
  },
  responseDateTimeRenderOption: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description: `How dates in updatedData should be rendered (only with includeValuesInResponse): ${DATE_TIME_RENDER_DESCRIPTION}`,
  },
}

interface ReadRenderOptions {
  majorDimension?: string
  valueRenderOption?: string
  dateTimeRenderOption?: string
}

/** Appends the optional read-shaping query params that are set. */
export function appendReadRenderParams(searchParams: URLSearchParams, params: ReadRenderOptions) {
  if (params.majorDimension) searchParams.append('majorDimension', params.majorDimension)
  if (params.valueRenderOption) searchParams.append('valueRenderOption', params.valueRenderOption)
  if (params.dateTimeRenderOption) {
    searchParams.append('dateTimeRenderOption', params.dateTimeRenderOption)
  }
}

interface ResponseRenderOptions {
  responseValueRenderOption?: string
  responseDateTimeRenderOption?: string
}

/** Appends the optional `updatedData` render params that are set. */
export function appendResponseRenderParams(
  searchParams: URLSearchParams,
  params: ResponseRenderOptions
) {
  if (params.responseValueRenderOption) {
    searchParams.append('responseValueRenderOption', params.responseValueRenderOption)
  }
  if (params.responseDateTimeRenderOption) {
    searchParams.append('responseDateTimeRenderOption', params.responseDateTimeRenderOption)
  }
}

interface RawValueRange {
  range?: string
  majorDimension?: string
  values?: unknown[][]
}

/** Maps a `ValueRange` (e.g. `UpdateValuesResponse.updatedData`), or null when absent. */
export function mapValueRange(raw: RawValueRange | null | undefined) {
  if (!raw) return null
  return {
    range: raw.range ?? '',
    majorDimension: raw.majorDimension ?? 'ROWS',
    values: raw.values ?? [],
  }
}

export const UPDATED_DATA_OUTPUT: ToolOutputProperty = {
  type: 'json',
  description:
    'Values of the updated cells after the write, present only when includeValuesInResponse is true',
  optional: true,
  nullable: true,
  properties: {
    range: { type: 'string', description: 'The A1 range of the returned values' },
    majorDimension: { type: 'string', description: 'Major dimension (ROWS or COLUMNS)' },
    values: { type: 'array', description: 'The cell values as a 2D array' },
  },
}

/** Whether `value` is any object (an array or class instance included) a row reads keys from. */
function isKeyedRow(value: unknown): value is object {
  return typeof value === 'object' && value !== null
}

/**
 * Objects as sheet rows: a header row of every key the entries hold, then one row per entry, a
 * nested value as its JSON and a missing one empty. Any object entry (an array included) gives
 * its keys; anything else is an empty row.
 */
function objectsToSheetRows(objects: unknown[]): unknown[][] {
  const headers = [...new Set(objects.flatMap((row) => (isKeyedRow(row) ? Object.keys(row) : [])))]
  const rows = objects.map((row) => {
    if (!isKeyedRow(row)) return Array(headers.length).fill('')
    return headers.map((key) => {
      const value: unknown = Reflect.get(row, key)
      if (value !== null && typeof value === 'object') return JSON.stringify(value)
      return value === undefined ? '' : value
    })
  })
  return [headers, ...rows]
}

/** Whether `values` is a non-empty array whose first entry is an object, not a row. */
function holdsObjects(values: unknown): values is unknown[] {
  return (
    Array.isArray(values) &&
    values.length > 0 &&
    typeof values[0] === 'object' &&
    !Array.isArray(values[0])
  )
}

/** `values` as written: an array of objects as {@link objectsToSheetRows}, anything else as given. */
export function writeSheetRows(values: unknown): unknown {
  const given = values || []
  return holdsObjects(given) ? objectsToSheetRows(given) : given
}

/** `values` parsed from a JSON string, or the string as one cell when it is not JSON. */
function parseSheetValues(values: string): unknown {
  try {
    return JSON.parse(values)
  } catch {
    try {
      return JSON.parse(values.replace(/\n/g, '\\n').replace(/\r/g, '\\r').replace(/\t/g, '\\t'))
    } catch {
      return [[values]]
    }
  }
}

/**
 * `values` as appended: a JSON string parsed, an array of objects as {@link objectsToSheetRows},
 * a scalar as one cell, and each scalar entry of an array as a one-cell row.
 */
export function appendSheetRows(values: unknown): unknown[][] {
  const given = values || []
  const parsed = typeof given === 'string' ? parseSheetValues(given) : given
  if (holdsObjects(parsed)) return objectsToSheetRows(parsed)
  if (!Array.isArray(parsed)) return [[String(parsed)]]
  return parsed.map((row) => (Array.isArray(row) ? row : [String(row)]))
}

interface SheetWriteCounts {
  updatedRows: number
  updatedColumns: number
  updatedCells: number
}

/**
 * The counts a write of `values` reports, or null when the request alone cannot say: `values`
 * is not a grid, or a null cell leaves the sheet's value in place. An empty row or column writes
 * no cell, so it is not counted as updated.
 */
function sheetWriteCounts(values: unknown, majorDimension: string): SheetWriteCounts | null {
  if (!Array.isArray(values) || !values.every(Array.isArray)) return null
  const rows: unknown[][] = values
  if (rows.some((row) => row.some((cell) => cell === null || cell === undefined))) return null
  const lines = rows.filter((row) => row.length > 0).length
  const width = rows.reduce((widest, row) => Math.max(widest, row.length), 0)
  const cells = rows.reduce((total, row) => total + row.length, 0)
  const byColumns = majorDimension === 'COLUMNS'
  return {
    updatedRows: byColumns ? width : lines,
    updatedColumns: byColumns ? lines : width,
    updatedCells: cells,
  }
}

/** `values` as updated: a scalar as one cell, and each scalar entry of an array as a one-cell row. */
export function updateSheetRows(values: unknown): unknown[][] {
  const given = values || []
  if (!Array.isArray(given)) return [[given]]
  return given.map((row) => (Array.isArray(row) ? row : [row]))
}

/**
 * A dry run's placeholder for a values write (append, write or update) of `values` as sent: the
 * counts the grid determines, the spreadsheet it names, and `updatedData` (dropped by a tool that
 * does not declare it) holding the values as written, before the sheet renders them, or null when
 * the call asks for none. The ranges the sheet resolves stay placeholders.
 */
export function sheetWritePlaceholder(
  params: {
    spreadsheetId: string
    majorDimension?: string
    includeValuesInResponse?: boolean
  },
  values: unknown
): Record<string, unknown> {
  const majorDimension = params.majorDimension || 'ROWS'
  const spreadsheetId = String(params.spreadsheetId).trim()
  return {
    ...sheetWriteCounts(values, majorDimension),
    metadata: {
      spreadsheetId,
      spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
    },
    updatedData: params.includeValuesInResponse ? { majorDimension, values } : null,
  }
}

/** A `GridRange`: 0-based indexes, start inclusive and end exclusive; a missing index is unbounded. */
export interface SheetsGridRange {
  sheetId: number
  startRowIndex?: number
  endRowIndex?: number
  startColumnIndex?: number
  endColumnIndex?: number
}

/** Column letters (`A`, `Z`, `AA`) as a 0-based column index. */
export function columnLettersToIndex(letters: string): number {
  const normalized = letters.trim().toUpperCase()
  if (!/^[A-Z]+$/.test(normalized)) {
    throw new Error(`Invalid column "${letters}": use column letters such as A, Z or AA`)
  }
  let index = 0
  for (const char of normalized) {
    index = index * 26 + (char.charCodeAt(0) - 64)
  }
  return index - 1
}

const A1_CELL = /^\$?([A-Za-z]*)\$?(\d*)$/

function parseA1Cell(cell: string): { column?: number; row?: number } {
  const match = A1_CELL.exec(cell.trim())
  if (!match || (!match[1] && !match[2])) {
    throw new Error(`Invalid cell reference "${cell}"`)
  }
  const row = match[2] ? Number.parseInt(match[2], 10) : undefined
  if (row === 0) throw new Error(`Invalid cell reference "${cell}": rows start at 1`)
  return {
    column: match[1] ? columnLettersToIndex(match[1]) : undefined,
    row: row === undefined ? undefined : row - 1,
  }
}

/**
 * An A1 range on one sheet (`A1:D10`, `B3`, `A:C`, `2:5`, `B2:D`) as a `GridRange` on `sheetId`.
 * A blank range is the whole sheet. The sheet is named by `sheetId`, so a range carrying its own
 * sheet name (`Sheet1!A1`) is rejected rather than silently aimed at another tab.
 */
export function a1ToGridRange(sheetId: number, a1?: string): SheetsGridRange {
  const trimmed = a1?.trim()
  if (!trimmed) return { sheetId }
  if (trimmed.includes('!')) {
    throw new Error(
      `Range "${trimmed}" includes a sheet name; pass only the cell range (e.g. A1:D10) and choose the sheet by its ID`
    )
  }
  const [startPart, endPart, ...extra] = trimmed.split(':')
  if (extra.length > 0) throw new Error(`Invalid range "${trimmed}"`)
  const start = parseA1Cell(startPart)
  if (endPart === undefined) {
    if (start.column === undefined || start.row === undefined) {
      throw new Error(`Invalid range "${trimmed}": a single cell needs a column and a row, e.g. B3`)
    }
    return {
      sheetId,
      startRowIndex: start.row,
      endRowIndex: start.row + 1,
      startColumnIndex: start.column,
      endColumnIndex: start.column + 1,
    }
  }
  const end = parseA1Cell(endPart)
  const range: SheetsGridRange = { sheetId }
  if (start.row !== undefined) range.startRowIndex = start.row
  if (end.row !== undefined) range.endRowIndex = end.row + 1
  if (start.column !== undefined) range.startColumnIndex = start.column
  if (end.column !== undefined) range.endColumnIndex = end.column + 1
  if (
    (range.startRowIndex !== undefined &&
      range.endRowIndex !== undefined &&
      range.endRowIndex <= range.startRowIndex) ||
    (range.startColumnIndex !== undefined &&
      range.endColumnIndex !== undefined &&
      range.endColumnIndex <= range.startColumnIndex)
  ) {
    throw new Error(`Invalid range "${trimmed}": the end comes before the start`)
  }
  return range
}

/** A hex color (`#RRGGBB`, `#RGB` or bare hex) as a Sheets `ColorStyle`. */
export function hexToColorStyle(hex: string) {
  const color = hexToOpaqueColor(hex)
  if (!color) throw new Error(`Invalid color "${hex}": use a hex color such as #FF0000`)
  return color
}

/** URL, method and headers for `POST spreadsheets/{id}:batchUpdate`. */
export const SHEETS_BATCH_UPDATE_REQUEST = {
  url: (params: { spreadsheetId: string }) => {
    const spreadsheetId = params.spreadsheetId?.trim()
    if (!spreadsheetId) throw new Error('Spreadsheet ID is required')
    return `https://sheets.googleapis.com/v4/spreadsheets/${safeUrlPathSegment(spreadsheetId, 'spreadsheetId')}:batchUpdate`
  },
  method: 'POST' as const,
  headers: (params: { accessToken: string }) => {
    if (!params.accessToken) throw new Error('Access token is required')
    return {
      Authorization: `Bearer ${params.accessToken}`,
      'Content-Type': 'application/json',
    }
  },
}

/** Hidden token plus spreadsheet ID, the params every batchUpdate tool takes. */
export const SPREADSHEET_PARAMS: ToolParams = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'The access token for the Google Sheets API',
  },
  spreadsheetId: {
    type: 'string',
    required: true,
    visibility: 'user-or-llm',
    description: 'Google Sheets spreadsheet ID',
  },
}

/** The `sheetId` param, the numeric tab ID a batchUpdate request targets. */
export const SHEET_ID_PARAM: ToolParams = {
  sheetId: {
    type: 'number',
    required: true,
    visibility: 'user-or-llm',
    description:
      'The numeric ID of the sheet/tab (not the sheet name). Use Get Spreadsheet to find sheet IDs.',
  },
}

/** The optional A1 `range` param, converted to a `GridRange` on the chosen sheet. */
export const GRID_RANGE_PARAM: ToolParams = {
  range: {
    type: 'string',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Cell range on the sheet in A1 notation without the sheet name (e.g. "A1:D10", "A:C", "2:50"). Leave empty for the whole sheet.',
  },
}

/** Spreadsheet ID and URL, the `metadata` every Sheets V2 tool returns. */
function spreadsheetMetadata(spreadsheetId: string) {
  return {
    spreadsheetId,
    spreadsheetUrl: `https://docs.google.com/spreadsheets/d/${spreadsheetId}`,
  }
}

export type SpreadsheetMetadata = ReturnType<typeof spreadsheetMetadata>

/** The `spreadsheets.batchUpdate` reply fields the Sheets V2 tools read; other replies are empty. */
interface SheetsBatchUpdateReply {
  addSheet?: {
    properties?: {
      sheetId?: number
      title?: string
      index?: number
      gridProperties?: { rowCount?: number; columnCount?: number }
    }
  }
  findReplace?: {
    valuesChanged?: number
    formulasChanged?: number
    rowsChanged?: number
    sheetsChanged?: number
    occurrencesChanged?: number
  }
  deleteDuplicates?: { duplicatesRemovedCount?: number }
  trimWhitespace?: { cellsChangedCount?: number }
}

/**
 * A `spreadsheets.batchUpdate` response read once: its replies, plus the spreadsheet ID (the
 * response's, else the requested one) and that spreadsheet's metadata.
 */
export async function readSheetsBatchUpdate(
  response: Response,
  params?: { spreadsheetId?: string }
): Promise<{
  replies: SheetsBatchUpdateReply[]
  spreadsheetId: string
  metadata: SpreadsheetMetadata
}> {
  const data = await response.json()
  const spreadsheetId: string = data.spreadsheetId ?? params?.spreadsheetId?.trim() ?? ''
  return {
    replies: Array.isArray(data.replies) ? data.replies : [],
    spreadsheetId,
    metadata: spreadsheetMetadata(spreadsheetId),
  }
}

export const SPREADSHEET_METADATA_OUTPUT: ToolOutputProperty = {
  type: 'json',
  description: 'Spreadsheet metadata including ID and URL',
  properties: {
    spreadsheetId: { type: 'string', description: 'Google Sheets spreadsheet ID' },
    spreadsheetUrl: { type: 'string', description: 'Spreadsheet URL' },
  },
}

/** The range a read without one covers: rows 1 to 1000 of columns A to Z. */
export const DEFAULT_READ_RANGE = 'A1:Z1000'
const DEFAULT_READ_ROWS = 1000
const DEFAULT_READ_COLUMNS = 26

/**
 * Whether values read from {@link DEFAULT_READ_RANGE} reach its last row or last column, so the
 * sheet may hold data the default read cut off. The API drops trailing empty rows and columns,
 * so a full-length row or column means its edge cell holds data.
 */
export function reachesDefaultReadEdge(values: unknown[][], majorDimension?: string): boolean {
  const [lines, cells] =
    majorDimension === 'COLUMNS'
      ? [DEFAULT_READ_COLUMNS, DEFAULT_READ_ROWS]
      : [DEFAULT_READ_ROWS, DEFAULT_READ_COLUMNS]
  return (
    values.length >= lines || values.some((line) => Array.isArray(line) && line.length >= cells)
  )
}

export const MAY_BE_TRUNCATED_OUTPUT: ToolOutputProperty = {
  type: 'boolean',
  description:
    'Present only when no range was given: true when the data reaches row 1000 or column Z of the default A1:Z1000 range, so the sheet may hold more. Pass a cell range to read past it.',
  optional: true,
}
