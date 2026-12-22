'use client'

import { useEffect, useState } from 'react'
import { Menu } from '@sim/emcn/menu'
import { toError } from '@sim/utils/errors'
import type { WorkBook } from 'xlsx'
import { FileControls } from '@/components/file-viewer/file-controls'
import { PreviewError, resolvePreviewError } from '@/components/file-viewer/preview-shared'
import { SheetGridPreview } from '@/components/file-viewer/sheet-grid'
import { truncationNotice } from '@/components/file-viewer/sheet-grid-data'
import { useDocPreviewBinary } from '@/components/file-viewer/use-doc-preview-binary'
import {
  readXlsxPreviewData,
  readXlsxWorkbook,
  type XlsxPreviewData,
} from '@/components/file-viewer/xlsx-preview-data'
import { assertOoxmlPreviewWithinLimits } from '@/lib/file-parsers/ooxml-preview-guard'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

/** A sheet as read, or why it could not be: one bad sheet leaves the others a choice away. */
type XlsxSheet = { name: string } & (XlsxPreviewData | { error: string })

interface XlsxPreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
}

/** A workbook, one sheet at a time as a spreadsheet grid, each read when it is chosen. */
export function XlsxPreview({ file, workspaceId }: XlsxPreviewProps) {
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data
  const [workbook, setWorkbook] = useState<WorkBook | null>(null)
  const [chosenSheet, setChosenSheet] = useState('')
  const [sheet, setSheet] = useState<XlsxSheet | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  /** The chosen sheet stays open as the file is rewritten, for as long as it is in it. */
  const sheetNames = workbook?.SheetNames ?? []
  const activeSheet = sheetNames.includes(chosenSheet) ? chosenSheet : sheetNames[0]

  useEffect(() => {
    if (!fileData) return
    let cancelled = false
    const parse = async () => {
      try {
        setRenderError(null)
        await assertOoxmlPreviewWithinLimits(fileData)
        const XLSX = await import('xlsx')
        const parsed = readXlsxWorkbook(XLSX, fileData)
        if (!cancelled) setWorkbook(parsed)
      } catch (error) {
        if (!cancelled) setRenderError(toError(error).message || 'Failed to parse spreadsheet')
      }
    }
    void parse()
    return () => {
      cancelled = true
    }
  }, [fileData])

  useEffect(() => {
    if (!workbook || !activeSheet) return
    let cancelled = false
    const parseSheet = async () => {
      try {
        const XLSX = await import('xlsx')
        const data = readXlsxPreviewData(XLSX, workbook.Sheets[activeSheet])
        if (!cancelled) setSheet({ name: activeSheet, ...data })
      } catch (error) {
        if (!cancelled)
          setSheet({ name: activeSheet, error: toError(error).message || 'Failed to parse sheet' })
      }
    }
    void parseSheet()
    return () => {
      cancelled = true
    }
  }, [workbook, activeSheet])

  const failure = resolvePreviewError(preview.error, renderError)
  if (failure) return <PreviewError label='spreadsheet' error={failure} />
  if (!fileData || !sheet) return null
  return (
    <>
      {sheetNames.length > 1 && (
        <FileControls side='start'>
          <Menu
            label='Sheet'
            icon='I033'
            triggerSize='default'
            options={sheetNames}
            value={activeSheet}
            onValueChange={setChosenSheet}
          />
        </FileControls>
      )}
      {'error' in sheet ? (
        <PreviewError label='sheet' error={sheet.error} />
      ) : (
        <SheetGridPreview key={sheet.name} data={sheet} notice={truncationNotice(sheet)} />
      )}
    </>
  )
}
