'use client'

import { useEffect, useRef, useState } from 'react'
import { toError } from '@sim/utils/errors'
import { CONTENTS_DEPTH, type FileHeading } from '@/components/file-viewer/contents-menu'
import frameStyles from '@/components/file-viewer/document-frame.module.css'
import styles from '@/components/file-viewer/docx-preview.module.css'
import { DocumentFindBar, useDocumentFind } from '@/components/file-viewer/file-find'
import { PreviewControls } from '@/components/file-viewer/preview-controls'
import { PreviewError, resolvePreviewError } from '@/components/file-viewer/preview-shared'
import { useDocumentPages, useDocumentZoom } from '@/components/file-viewer/preview-zoom'
import { useDocPreviewBinary } from '@/components/file-viewer/use-doc-preview-binary'
import { useFadingEdges } from '@/components/file-viewer/use-fading-edges'
import { sanitizeRenderedHyperlinks, stripEmbeddedFrames } from '@/lib/core/security/url-safety'
import { assertOoxmlPreviewWithinLimits } from '@/lib/file-parsers/ooxml-preview-guard'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

/** Sets each page docx-preview drew, at the width its section gives it, as a sheet of the frame's. */
function layOutPages(host: HTMLElement): number {
  const sections = [...host.querySelectorAll<HTMLElement>('section[class~="docx"]')]
  /** All read before any is moved, so a long document is laid out once. */
  const widths = sections.map((section) => getComputedStyle(section).width)
  sections.forEach((section, index) => {
    const page = document.createElement('div')
    page.className = frameStyles.page
    page.dataset.page = ''
    section.replaceWith(page)
    page.append(section)
    section.classList.add(frameStyles.sheet)
    section.style.width = widths[index]
    section.style.background = 'white'
    section.style.setProperty('--page-width', String(Number.parseFloat(widths[index])))
  })
  return sections.length
}

/** The paragraphs Word styles as headings, whose style's name docx-preview keeps as a class. */
function readHeadings(host: HTMLElement): FileHeading[] {
  return [...host.querySelectorAll<HTMLElement>('p[class*="docx_heading"]')].flatMap((heading) => {
    const level = Number(/docx_heading(\d)/.exec(heading.className)?.[1])
    const title = heading.textContent.trim()
    if (!title || !(level <= CONTENTS_DEPTH)) return []
    const onSelect = () => heading.scrollIntoView({ behavior: 'smooth', block: 'start' })
    return [{ title, level, onSelect }]
  })
}

interface DocxPreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
  /** Whether this document claims Cmd/Ctrl+F. */
  enableFind: boolean
}

/** A Word document's pages, sanitized, each as wide as the page's column, with page steps and zoom. */
export function DocxPreview({ file, workspaceId, enableFind }: DocxPreviewProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data
  /** Why a version could not be drawn, kept with it so the next one is tried afresh. */
  const [failed, setFailed] = useState<{ data: ArrayBuffer; message: string } | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [headings, setHeadings] = useState<FileHeading[]>([])
  const [rendered, setRendered] = useState(false)

  useFadingEdges(frame)
  const zoom = useDocumentZoom(frame)
  const pages = useDocumentPages(frame, pageCount)
  const find = useDocumentFind(frame, enableFind)

  useEffect(() => {
    const host = hostRef.current
    if (!host || !frame || !fileData) return
    let cancelled = false
    const render = async () => {
      try {
        await assertOoxmlPreviewWithinLimits(fileData)
        const { renderAsync } = await import('docx-preview')
        if (cancelled || !hostRef.current) return
        hostRef.current.innerHTML = ''
        await renderAsync(fileData, hostRef.current, undefined, {
          inWrapper: true,
          ignoreWidth: false,
          ignoreHeight: false,
          renderAltChunks: false,
        })
        if (cancelled || !hostRef.current) return
        sanitizeRenderedHyperlinks(hostRef.current)
        stripEmbeddedFrames(hostRef.current)
        setPageCount(layOutPages(hostRef.current))
        setHeadings(readHeadings(hostRef.current))
        setRendered(true)
      } catch (error) {
        if (!cancelled)
          setFailed({
            data: fileData,
            message: toError(error).message || 'Failed to render document',
          })
      }
    }
    void render()
    return () => {
      cancelled = true
    }
  }, [frame, fileData])

  const failure = resolvePreviewError(
    preview.error,
    failed && failed.data === fileData ? failed.message : null
  )
  if (failure) return <PreviewError label='document' error={failure} />

  return (
    <>
      {rendered && (
        <PreviewControls
          onFind={enableFind ? find.onOpen : undefined}
          headings={headings}
          pages={{ ...pages, noun: 'page' }}
          zoom={{ percent: zoom.percent, onChange: zoom.onChange, onFit: zoom.onFit }}
        />
      )}
      <DocumentFindBar find={find} />
      <div ref={setFrame} className={frameStyles.frame}>
        <div ref={hostRef} className={styles.host} data-rendered={rendered || undefined} />
      </div>
    </>
  )
}
