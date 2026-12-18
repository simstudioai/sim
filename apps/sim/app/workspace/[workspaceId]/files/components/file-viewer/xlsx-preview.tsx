'use client'

import { memo, useEffect, useRef, useState } from 'react'
import { Chip } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import type { WorkBook } from 'xlsx'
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
  readXlsxPreviewData,
  readXlsxWorkbook,
  visibleSheetNames,
  type XlsxPreviewData,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/xlsx-preview-data'

const logger = createLogger('XlsxPreview')

export const XlsxPreview = memo(function XlsxPreview({
  file,
  workspaceId,
}: {
  file: WorkspaceFileRecord
  workspaceId: string
}) {
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data

  const [sheetNames, setSheetNames] = useState<string[]>([])
  const [activeSheet, setActiveSheet] = useState(0)
  const [currentSheet, setCurrentSheet] = useState<XlsxPreviewData | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  const workbookRef = useRef<WorkBook | null>(null)

  useEffect(() => {
    if (!fileData) return
    const data = fileData

    let cancelled = false

    async function parse() {
      try {
        setRenderError(null)
        await assertOoxmlPreviewWithinLimits(data)
        const XLSX = await import('xlsx')
        const workbook = readXlsxWorkbook(XLSX, data)
        if (!cancelled) {
          workbookRef.current = workbook
          setSheetNames(visibleSheetNames(workbook))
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

  useEffect(() => {
    const workbook = workbookRef.current
    if (sheetNames.length === 0 || !workbook) return

    let cancelled = false

    async function parseSheet(workbook: WorkBook) {
      try {
        const XLSX = await import('xlsx')
        const data = readXlsxPreviewData(XLSX, workbook.Sheets[sheetNames[activeSheet]])
        if (!cancelled) setCurrentSheet(data)
      } catch (err) {
        if (!cancelled) {
          const msg = toError(err).message || 'Failed to parse sheet'
          logger.error('XLSX sheet parse failed', { error: msg })
          setRenderError(msg)
        }
      }
    }

    parseSheet(workbook)
    return () => {
      cancelled = true
    }
  }, [sheetNames, activeSheet])

  const error = resolvePreviewError(preview.error, renderError)
  if (error) return <PreviewError label='spreadsheet' error={error} />
  if (!fileData || currentSheet === null) {
    return <PreviewLoadingFrame className='flex flex-1 flex-col overflow-hidden' />
  }

  return (
    <div className='flex flex-1 flex-col overflow-hidden'>
      <div className='flex shrink-0 items-center border-[var(--border)] border-b bg-[var(--surface-1)] px-2 py-1'>
        <div className='flex items-center gap-1 overflow-x-auto'>
          {sheetNames.map((name, i) => (
            <Chip
              key={name}
              active={i === activeSheet}
              onClick={() => setActiveSheet(i)}
              className='shrink-0'
            >
              {name}
            </Chip>
          ))}
        </div>
      </div>
      <SheetGridPreview data={currentSheet} notice={truncationNotice(currentSheet)} />
    </div>
  )
})
