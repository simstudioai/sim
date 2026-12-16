'use client'

import { useEffect, useMemo, useState } from 'react'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { CSV_PREVIEW_MAX_ROWS } from '@/lib/api/contracts/workspace-file-table'
import { detectDelimiter } from '@/lib/file-parsers/csv-delimiter'
import { CSV_PREVIEW_PARSE_OPTIONS } from '@/lib/file-parsers/csv-preview-options'
import {
  type CsvImportFileDescriptor,
  useCsvTruncationImport,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/csv-import'
import { SheetGridPreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/sheet-grid'
import {
  gridFromRecords,
  truncationNotice,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/sheet-grid-data'

const logger = createLogger('CsvPreview')

type CsvParse = typeof import('csv-parse/sync').parse

/** Loads `csv-parse/sync` when a CSV opens, so the file viewer does not carry it otherwise. */
export function useCsvParse(): { parse: CsvParse | null; error: string | null } {
  const [parse, setParse] = useState<CsvParse | null>(null)
  const [error, setError] = useState<string | null>(null)
  useEffect(() => {
    let cancelled = false
    import('csv-parse/sync').then(
      (module) => {
        if (!cancelled) setParse(() => module.parse)
      },
      (err) => {
        const message = toError(err).message
        logger.error('CSV parser failed to load', { error: message })
        if (!cancelled) setError(message)
      }
    )
    return () => {
      cancelled = true
    }
  }, [])
  return { parse, error }
}

/**
 * Parses CSV text the way the server-streamed preview does, reading one record
 * past {@link CSV_PREVIEW_MAX_ROWS} so the grid can tell the file goes on. The
 * delimiter is sniffed from the first line that is not blank.
 */
export function readCsvPreviewRecords(parse: CsvParse, text: string): string[][] {
  return parse(text, {
    ...CSV_PREVIEW_PARSE_OPTIONS,
    delimiter: detectDelimiter(text.match(/^.*\S.*$/m)?.[0] ?? ''),
    to: CSV_PREVIEW_MAX_ROWS + 1,
  })
}

/**
 * The grid for a CSV's records: up to {@link CSV_PREVIEW_MAX_ROWS} rows, like
 * the xlsx grid, cut short when there are more records than that or when the
 * source already stopped early.
 */
export function csvPreviewGrid(records: string[][], sourceTruncated = false) {
  return {
    ...gridFromRecords(records.slice(0, CSV_PREVIEW_MAX_ROWS)),
    rowTruncated: sourceTruncated || records.length > CSV_PREVIEW_MAX_ROWS,
  }
}

interface CsvGridPreviewProps {
  /** The file's records from its first line, including any past the preview cap. */
  records: string[][]
  /** Set when the source already stopped short of the end of the file. */
  truncated?: boolean
  workspaceId: string
  file: CsvImportFileDescriptor
  readOnly?: boolean
}

/**
 * A CSV drawn as a spreadsheet grid, the same way xlsx files are. Row 1 is
 * data rather than a header, so a file that opens with a title line keeps
 * every column. It shows up to {@link CSV_PREVIEW_MAX_ROWS} rows, like the
 * xlsx grid; when the file has more, a toast offers to import it as a table,
 * and more columns than the grid draws get a notice below it.
 */
export function CsvGridPreview({
  records,
  truncated,
  workspaceId,
  file,
  readOnly,
}: CsvGridPreviewProps) {
  const grid = useMemo(() => csvPreviewGrid(records, truncated), [records, truncated])
  useCsvTruncationImport(
    workspaceId,
    file,
    grid.rowTruncated && grid.rows.length > 0 ? grid.rows.length : null,
    readOnly
  )

  return (
    <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
      <SheetGridPreview data={grid} notice={truncationNotice({ ...grid, rowTruncated: false })} />
    </div>
  )
}
