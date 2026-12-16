'use client'

import { useEffect, useRef, useState } from 'react'
import { Tabs } from '@sim/emcn/tabs'
import { toError } from '@sim/utils/errors'
import type { WorkBook } from 'xlsx'
import { PreviewError, resolvePreviewError } from '@/components/file-viewer/preview-shared'
import { SheetGridPreview } from '@/components/file-viewer/sheet-grid'
import { truncationNotice } from '@/components/file-viewer/sheet-grid-data'
import styles from '@/components/file-viewer/table-frame.module.css'
import { useDocPreviewBinary } from '@/components/file-viewer/use-doc-preview-binary'
import {
  readXlsxPreviewData,
  readXlsxWorkbook,
  type XlsxPreviewData,
} from '@/components/file-viewer/xlsx-preview-data'
import { assertOoxmlPreviewWithinLimits } from '@/lib/file-parsers/ooxml-preview-guard'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

interface XlsxSheet extends XlsxPreviewData {
  name: string
}

interface XlsxPreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
}

/** A workbook with a tab per sheet, each drawn as a spreadsheet grid and read on demand. */
export function XlsxPreview({ file, workspaceId }: XlsxPreviewProps) {
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data
  const [sheetNames, setSheetNames] = useState<string[]>([])
  const [activeSheet, setActiveSheet] = useState('')
  const [sheet, setSheet] = useState<XlsxSheet | null>(null)
  const [renderError, setRenderError] = useState<string | null>(null)
  const workbookRef = useRef<WorkBook | null>(null)

  useEffect(() => {
    if (!fileData) return
    let cancelled = false
    const parse = async () => {
      try {
        setRenderError(null)
        await assertOoxmlPreviewWithinLimits(fileData)
        const XLSX = await import('xlsx')
        const workbook = readXlsxWorkbook(XLSX, fileData)
        if (cancelled) return
        workbookRef.current = workbook
        setSheetNames(workbook.SheetNames)
        setActiveSheet(workbook.SheetNames[0] ?? '')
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
    const workbook = workbookRef.current
    if (!workbook || !activeSheet) return
    let cancelled = false
    const parseSheet = async () => {
      try {
        const XLSX = await import('xlsx')
        const data = readXlsxPreviewData(XLSX, workbook.Sheets[activeSheet])
        if (!cancelled) setSheet({ name: activeSheet, ...data })
      } catch (error) {
        if (!cancelled) setRenderError(toError(error).message || 'Failed to parse sheet')
      }
    }
    void parseSheet()
    return () => {
      cancelled = true
    }
  }, [activeSheet])

  const failure = resolvePreviewError(preview.error, renderError)
  if (failure) return <PreviewError label='spreadsheet' error={failure} />
  if (!fileData || !sheet) return null
  const table = <SheetGridPreview data={sheet} notice={truncationNotice(sheet)} />
  return (
    <div className={styles.sheets}>
      <Tabs
        label='Sheets'
        current={activeSheet}
        onSelect={setActiveSheet}
        items={sheetNames.map((name) => ({
          id: name,
          label: name,
          content: name === sheet.name ? table : null,
        }))}
      />
    </div>
  )
}
