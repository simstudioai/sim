import { existsSync } from 'fs'
import { readFile } from 'fs/promises'
import { createLogger } from '@sim/logger'
import { truncate } from '@sim/utils/string'
import * as XLSX from 'xlsx'
import { CompleteTextBuilder } from '@/lib/file-parsers/complete-text'
import {
  FileParserError,
  isEncryptedOfficeParserError,
  toFileParserError,
} from '@/lib/file-parsers/errors'
import {
  normalizeSheetDisplayText,
  SHEET_DISPLAY_READ_OPTIONS,
} from '@/lib/file-parsers/sheet-display-text'
import type { FileParseOptions, FileParser, FileParseResult } from '@/lib/file-parsers/types'
import { sanitizeTextForUTF8, truncationNotice } from '@/lib/file-parsers/utils'
import { assertOoxmlArchiveWithinLimits } from '@/lib/file-parsers/zip-guard'

const logger = createLogger('XlsxParser')

// Configuration for handling large XLSX files
const CONFIG = {
  MAX_PREVIEW_ROWS: 1000, // Only keep first 1000 rows for preview
  MAX_PREVIEW_COLUMNS: 256,
  MAX_SAMPLE_ROWS: 100, // Sample for metadata
  MAX_SAMPLE_COLUMNS: 32,
  MAX_SAMPLE_CELL_LENGTH: 256,
  MAX_SAMPLE_CHARACTERS: 1024 * 1024,
  MAX_CONTENT_SIZE: 10 * 1024 * 1024, // 10MB max content size
}

const CONTENT_LIMIT_NOTICE = truncationNotice('Content truncated due to size limits')

function sliceUtf8WithinByteLimit(value: string, maxBytes: number): string {
  if (maxBytes <= 0) return ''
  if (Buffer.byteLength(value, 'utf8') <= maxBytes) return value

  let low = 0
  let high = value.length
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (Buffer.byteLength(value.slice(0, middle), 'utf8') <= maxBytes) low = middle
    else high = middle - 1
  }
  return value.slice(0, low)
}

/**
 * The part of a sheet's saved range that holds values, or null when none does.
 *
 * Excel keeps `!ref` as wide and as long as formatting ever reached, so it can
 * run far past the data. Only populated cells are visited, because a single
 * cell in the last column makes its row 16,384 slots long. A chart sheet has
 * no dense data, so its saved range stands.
 */
function findUsedRange(sheet: XLSX.WorkSheet): XLSX.Range | null {
  if (!sheet['!ref']) return null
  const savedRange = XLSX.utils.decode_range(sheet['!ref'])
  const data: (XLSX.CellObject[] | undefined)[] | undefined = sheet['!data']
  if (!data) return savedRange
  const { s: start, e: end } = savedRange
  let lastRow = -1
  let lastColumn = -1
  for (const rowKey in data) {
    const r = Number(rowKey)
    const row = data[r]
    if (!row || r < start.r || r > end.r) continue
    for (const columnKey in row) {
      const c = Number(columnKey)
      if (c < start.c || c > end.c) continue
      const cell = row[c]
      if (!cell || cell.t === 'z' || cell.v == null || cell.v === '') continue
      lastRow = Math.max(lastRow, r)
      lastColumn = Math.max(lastColumn, c)
    }
  }
  return lastRow < 0 ? null : { s: start, e: { r: lastRow, c: lastColumn } }
}

export class XlsxParser implements FileParser {
  /**
   * Read the file into a buffer and delegate to {@link parseBuffer} so the
   * decompression-bomb guard runs before SheetJS inflates the workbook.
   */
  async parseFile(filePath: string, options: FileParseOptions = {}): Promise<FileParseResult> {
    if (!filePath) {
      throw new Error('No file path provided')
    }

    if (!existsSync(filePath)) {
      throw new Error(`File not found: ${filePath}`)
    }

    logger.info(`Parsing XLSX file: ${filePath}`)

    const buffer = await readFile(filePath, { signal: options.signal })
    return this.parseBuffer(buffer, options)
  }

  async parseBuffer(buffer: Buffer, options: FileParseOptions = {}): Promise<FileParseResult> {
    options.signal?.throwIfAborted()
    try {
      const bufferSize = buffer.length
      logger.info(
        `Parsing XLSX buffer, size: ${bufferSize} bytes (${(bufferSize / 1024 / 1024).toFixed(2)} MB)`
      )

      if (!buffer || buffer.length === 0) {
        throw new FileParserError('empty_input', 'Empty buffer provided')
      }

      assertOoxmlArchiveWithinLimits(buffer)

      const workbook = XLSX.read(buffer, {
        type: 'buffer',
        dense: true, // Use dense mode for better memory efficiency
        sheetStubs: false, // Don't create stub cells
        ...SHEET_DISPLAY_READ_OPTIONS,
      })

      const result =
        options.contentMode === 'complete'
          ? this.processCompleteWorkbook(workbook, options)
          : this.processWorkbook(workbook)
      options.signal?.throwIfAborted()
      return result
    } catch (error) {
      options.signal?.throwIfAborted()
      logger.error('XLSX buffer parsing error:', error)
      if (isEncryptedOfficeParserError(error)) {
        throw new FileParserError(
          'encrypted_file',
          'This workbook is encrypted or password-protected',
          error
        )
      }
      throw toFileParserError(error, 'invalid_format', 'Failed to parse XLSX buffer')
    }
  }

  /** Visits populated cells, never the possibly enormous declared worksheet rectangle. */
  private processCompleteWorkbook(
    workbook: XLSX.WorkBook,
    options: FileParseOptions
  ): FileParseResult {
    const content = new CompleteTextBuilder(options.maxTextBytes)
    let rowCount = 0
    for (const sheetName of workbook.SheetNames) {
      options.signal?.throwIfAborted()
      const sheet = workbook.Sheets[sheetName]
      const data: (XLSX.CellObject[] | undefined)[] | undefined = sheet['!data']
      if (!data) {
        if (!sheet['!ref']) continue
        throw new FileParserError(
          'runtime_failure',
          'Complete spreadsheet extraction requires dense cell data'
        )
      }
      content.append(`\n=== Sheet: ${sanitizeTextForUTF8(sheetName)} ===\n`)
      for (const rowKey in data) {
        if (!Object.hasOwn(data, rowKey) || !/^\d+$/.test(rowKey)) continue
        options.signal?.throwIfAborted()
        const row = data[Number(rowKey)]
        if (!row) continue
        const rowText = new CompleteTextBuilder(options.maxTextBytes)
        let previousColumn = -1
        let meaningful = false
        for (const columnKey in row) {
          if (!Object.hasOwn(row, columnKey) || !/^\d+$/.test(columnKey)) continue
          const column = Number(columnKey)
          if (column > 16383)
            throw new FileParserError(
              'complexity_limit',
              'Spreadsheet column exceeds the Excel format limit'
            )
          const cell = row[column]
          if (!cell || cell.t === 'z') continue
          const address = { r: Number(rowKey), c: column }
          normalizeSheetDisplayText(sheet, { s: address, e: address }, XLSX.utils)
          const value = this.truncateCell(XLSX.utils.format_cell(cell))
          rowText.append('\t'.repeat(previousColumn < 0 ? column : column - previousColumn))
          rowText.append(value)
          previousColumn = column
          meaningful ||= value.trim().length > 0
        }
        if (meaningful) {
          content.append(rowText.finish())
          content.append('\n')
          rowCount++
        }
      }
    }
    return {
      content: content.finish(),
      metadata: { rowCount, truncated: false, degraded: rowCount === 0 },
    }
  }

  private processWorkbook(workbook: XLSX.WorkBook): FileParseResult {
    const sheetNames = workbook.SheetNames
    let content = ''
    let totalRows = 0
    let truncated = false
    let contentSize = 0
    let hasMeaningfulCellContent = false
    let outputLimitReached = false
    let sampleCharacters = 0
    const sampledData: unknown[][] = []

    const appendContent = (value: string): boolean => {
      const remaining = CONFIG.MAX_CONTENT_SIZE - contentSize
      const valueBytes = Buffer.byteLength(value, 'utf8')
      if (valueBytes <= remaining) {
        content += value
        contentSize += valueBytes
        return true
      }

      const noticeBytes = Buffer.byteLength(CONTENT_LIMIT_NOTICE, 'utf8')
      const retainedContent = sliceUtf8WithinByteLimit(
        content,
        Math.max(0, CONFIG.MAX_CONTENT_SIZE - noticeBytes)
      )
      const retainedBytes = Buffer.byteLength(retainedContent, 'utf8')
      const prefix = sliceUtf8WithinByteLimit(
        value,
        Math.max(0, CONFIG.MAX_CONTENT_SIZE - retainedBytes - noticeBytes)
      )
      content = retainedContent + prefix + CONTENT_LIMIT_NOTICE
      contentSize = Buffer.byteLength(content, 'utf8')
      truncated = true
      outputLimitReached = true
      return false
    }

    for (const sheetName of sheetNames) {
      const worksheet = workbook.Sheets[sheetName]

      const range = findUsedRange(worksheet)
      const rowCount = range ? range.e.r - range.s.r + 1 : 0

      logger.info(`Processing sheet: ${sheetName} with ${rowCount} rows`)

      if (!appendContent(`\n=== Sheet: ${sanitizeTextForUTF8(sheetName)} ===\n`)) break

      if (!range) {
        if (!appendContent('[Empty sheet]\n')) break
        continue
      }

      /**
       * Converted over a bounded window rather than the whole sheet.
       *
       * `sheet_to_json` allocates from the range it is given, not from the
       * populated cells, so one stray value far down a sheet materializes an
       * array for every row above it. The row cap below used to be applied after
       * the conversion, so it bounded the emitted string while the allocation it
       * was meant to bound had already happened: an 880 KB workbook exhausted
       * an 8 GB worker, and the same content exhausted 16 GB when this ran
       * inside the connector sync. No machine size fixes that, because the
       * allocation scales with a cell address the file chooses.
       *
       * `defval` is gone with it. Defaulting every cell in the range made each
       * row dense — allocation proportional to columns x rows rather than to
       * populated cells — and, because no row was left empty, it also silently
       * defeated the `blankrows: false` beside it.
       */
      const lastPreviewRow = Math.min(range.e.r, range.s.r + CONFIG.MAX_PREVIEW_ROWS - 1)
      const lastPreviewColumn = Math.min(range.e.c, range.s.c + CONFIG.MAX_PREVIEW_COLUMNS - 1)
      const previewRange = {
        s: { r: range.s.r, c: range.s.c },
        e: { r: lastPreviewRow, c: lastPreviewColumn },
      }

      /**
       * Indexed as the text a user sees, not the value Excel stores: `raw: false`
       * emits each cell's formatted text, so `$1,250.00` and `20%` survive
       * instead of `1250` and `0.2` — the same currency and percent text the
       * Google Sheets and Excel connectors request, so a Drive export of a sheet
       * indexes its numbers the way the connectors do. Dates and General numbers
       * are rewritten first because their file-formatted text is locale-shaped
       * or loses digits; dates therefore index as ISO text here where the
       * connectors carry the locale text.
       */
      normalizeSheetDisplayText(worksheet, previewRange, XLSX.utils)
      const sheetData = XLSX.utils.sheet_to_json<unknown[]>(worksheet, {
        header: 1,
        blankrows: false, // Skip blank rows
        raw: false,
        range: previewRange,
      })

      const actualRowCount = sheetData.length
      totalRows += rowCount

      for (const row of sheetData) {
        if (row.some((cell) => this.truncateCell(cell).trim().length > 0)) {
          hasMeaningfulCellContent = true
          break
        }
      }

      // Store limited sample for metadata
      if (sampledData.length < CONFIG.MAX_SAMPLE_ROWS) {
        const sampleSize = Math.min(CONFIG.MAX_SAMPLE_ROWS - sampledData.length, actualRowCount)
        for (const row of sheetData.slice(0, sampleSize)) {
          const sampleRow: string[] = []

          for (const cell of row.slice(0, CONFIG.MAX_SAMPLE_COLUMNS)) {
            const remaining = CONFIG.MAX_SAMPLE_CHARACTERS - sampleCharacters
            if (remaining <= 0) break

            const value = this.truncateCell(
              cell,
              Math.min(CONFIG.MAX_SAMPLE_CELL_LENGTH, remaining)
            )
            sampleRow.push(value)
            sampleCharacters += value.length
          }

          if (sampleRow.length > 0) sampledData.push(sampleRow)
          if (sampleCharacters >= CONFIG.MAX_SAMPLE_CHARACTERS) break
        }
      }

      for (const row of sheetData) {
        if (row.length > 0) {
          const rowString = row.map((cell) => this.truncateCell(cell)).join('\t')
          if (!appendContent(`${rowString}\n`)) break
        }
      }

      if (outputLimitReached) break

      /**
       * Truncated means the window cut the used range short. The converted
       * length cannot answer that: it never exceeds the cap, and it leaves out
       * blank rows.
       */
      const columnCount = range.e.c - range.s.c + 1
      if (rowCount > CONFIG.MAX_PREVIEW_ROWS || columnCount > CONFIG.MAX_PREVIEW_COLUMNS) {
        const rowSummary = `${rowCount.toLocaleString()} total rows, showing first ${actualRowCount.toLocaleString()}`
        const columnSummary = `${columnCount.toLocaleString()} total columns, showing first ${Math.min(columnCount, CONFIG.MAX_PREVIEW_COLUMNS).toLocaleString()}`
        appendContent(
          truncationNotice(
            [
              rowCount > CONFIG.MAX_PREVIEW_ROWS ? rowSummary : null,
              columnCount > CONFIG.MAX_PREVIEW_COLUMNS ? columnSummary : null,
            ]
              .filter((summary): summary is string => summary !== null)
              .join('; ')
          )
        )
        truncated = true
      }

      if (outputLimitReached) break
    }

    logger.info(
      `XLSX parsing completed: ${sheetNames.length} sheets, ${totalRows} total rows, truncated: ${truncated}`
    )

    const cleanContent = sanitizeTextForUTF8(content).trim()

    return {
      content: cleanContent,
      metadata: {
        sheetCount: sheetNames.length,
        sheetNames: sheetNames,
        totalRows: totalRows,
        truncated: truncated,
        degraded: !hasMeaningfulCellContent,
        sampledData: sampledData.slice(0, CONFIG.MAX_SAMPLE_ROWS),
        contentSize: contentSize,
      },
    }
  }

  private truncateCell(cell: unknown, maxLength?: number): string {
    if (cell === null || cell === undefined) {
      return ''
    }

    /**
     * A cell is one column: a tab or line break inside it (LibreOffice writes
     * rendered text with embedded newlines) would otherwise split the row.
     */
    let cellStr = String(cell).replace(/[\t\r\n]+/g, ' ')

    /**
     * Samples are previews; canonical content is bounded only by the aggregate
     * output ceiling so an otherwise valid long cell is never silently partial.
     */
    if (maxLength !== undefined && cellStr.length > maxLength) {
      cellStr = truncate(cellStr, Math.max(0, maxLength - 3))
    }

    return sanitizeTextForUTF8(cellStr)
  }
}
