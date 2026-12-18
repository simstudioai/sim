'use client'

import { memo, useEffect, useState } from 'react'
import { Chip } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { assertOoxmlPreviewWithinLimits } from '@/lib/file-parsers/ooxml-preview-guard'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import {
  PreviewError,
  PreviewLoadingFrame,
  resolvePreviewError,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'
import { SheetGridPreview } from '@/app/workspace/[workspaceId]/files/components/file-viewer/sheet-grid'
import { truncationNotice } from '@/app/workspace/[workspaceId]/files/components/file-viewer/sheet-grid-data'
import { useDocPreviewBinary } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-doc-preview-binary'
import {
  readXlsxPreview,
  type XlsxPreviewData,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/xlsx-preview-data'

const logger = createLogger('XlsxPreview')

/**
 * One version of a file: its tabs and the sheets read so far, by tab index. A sheet that failed to
 * read keeps its error, so the failure shows on its own tab only.
 */
interface ReadSheets {
  source: ArrayBuffer
  sheetNames: string[]
  grids: ReadonlyMap<number, XlsxPreviewData | Error>
}

export const XlsxPreview = memo(function XlsxPreview({
  file,
  workspaceId,
}: {
  file: WorkspaceFileRecord
  workspaceId: string
}) {
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data

  const [activeSheet, setActiveSheet] = useState(0)
  const [renderError, setRenderError] = useState<string | null>(null)
  /** Grids are kept so returning to a tab does not read it again. */
  const [readSheets, setReadSheets] = useState<ReadSheets | null>(null)
  const sheetsOfFile = readSheets?.source === fileData ? readSheets : null
  const currentSheet = sheetsOfFile?.grids.get(activeSheet) ?? null

  useEffect(() => {
    if (!fileData) return
    const data = fileData

    let cancelled = false

    async function parse() {
      try {
        setRenderError(null)
        await assertOoxmlPreviewWithinLimits(data)
        const XLSX = await import('xlsx')
        const { sheetNames, sheet } = readXlsxPreview(XLSX, data)
        if (!cancelled) {
          setReadSheets({ source: data, sheetNames, grids: new Map([[0, sheet]]) })
          setActiveSheet(0)
        }
      } catch (err) {
        if (!cancelled) {
          const msg = toError(err).message || 'Failed to parse spreadsheet'
          logger.error('XLSX parse failed', { error: msg })
          setRenderError(msg)
        }
      }
    }

    parse()
    return () => {
      cancelled = true
    }
  }, [fileData])

  async function showSheet(index: number) {
    setActiveSheet(index)
    if (!sheetsOfFile || sheetsOfFile.grids.has(index)) return
    const { source, sheetNames } = sheetsOfFile
    try {
      const XLSX = await import('xlsx')
      const { sheet } = readXlsxPreview(XLSX, source, sheetNames[index])
      setReadSheets((read) =>
        read?.source === source ? { ...read, grids: new Map(read.grids).set(index, sheet) } : read
      )
    } catch (err) {
      const error = toError(err)
      logger.error('XLSX sheet parse failed', { error: error.message })
      setReadSheets((read) =>
        read?.source === source ? { ...read, grids: new Map(read.grids).set(index, error) } : read
      )
    }
  }

  const error = resolvePreviewError(preview.error, renderError)
  if (error) return <PreviewError label='spreadsheet' error={error} />
  if (!sheetsOfFile) {
    return <PreviewLoadingFrame className='flex flex-1 flex-col overflow-hidden' />
  }

  return (
    <div className='flex flex-1 flex-col overflow-hidden'>
      <div className='flex shrink-0 items-center border-[var(--border)] border-b bg-[var(--surface-1)] px-2 py-1'>
        <div className='flex items-center gap-1 overflow-x-auto'>
          {sheetsOfFile.sheetNames.map((name, i) => (
            <Chip
              key={name}
              active={i === activeSheet}
              onClick={() => showSheet(i)}
              className='shrink-0'
            >
              {name}
            </Chip>
          ))}
        </div>
      </div>
      {currentSheet instanceof Error ? (
        <PreviewError label='sheet' error={currentSheet.message || 'Failed to parse sheet'} />
      ) : currentSheet ? (
        <SheetGridPreview data={currentSheet} notice={truncationNotice(currentSheet)} />
      ) : (
        <PreviewLoadingFrame className='flex flex-1 flex-col overflow-hidden' />
      )}
    </div>
  )
})
