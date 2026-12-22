'use client'

import { useEffect, useEffectEvent, useRef, useState } from 'react'
import { toError } from '@sim/utils/errors'
import frameStyles from '@/components/file-viewer/document-frame.module.css'
import styles from '@/components/file-viewer/docx-preview.module.css'
import { PreviewControls } from '@/components/file-viewer/preview-controls'
import { PreviewError, resolvePreviewError } from '@/components/file-viewer/preview-shared'
import {
  scaleAroundPoint,
  useDocumentPages,
  useDocumentZoom,
} from '@/components/file-viewer/preview-zoom'
import { useDocPreviewBinary } from '@/components/file-viewer/use-doc-preview-binary'
import { sanitizeRenderedHyperlinks, stripEmbeddedFrames } from '@/lib/core/security/url-safety'
import { assertOoxmlPreviewWithinLimits } from '@/lib/file-parsers/ooxml-preview-guard'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'

const RESIZE_DEBOUNCE_MS = 150
const PAGE_SELECTOR = 'section[class~="docx"]'
const WRAPPER_SELECTOR = '[class~="docx-wrapper"]'

/** docx-preview draws pages at their print size; where the pane is narrower they fit its width. */
function scalePages(wrapper: HTMLElement, frame: HTMLElement, percent: number) {
  /** A hidden pane has no width to fit, and its pages keep the size they had. */
  if (frame.clientWidth === 0) return
  wrapper.style.zoom = ''
  const printWidth = wrapper.querySelector<HTMLElement>(PAGE_SELECTOR)?.offsetWidth
  if (!printWidth) return
  const { paddingLeft, paddingRight } = getComputedStyle(frame)
  const available =
    frame.clientWidth - Number.parseFloat(paddingLeft) - Number.parseFloat(paddingRight)
  wrapper.style.zoom = String((Math.min(1, available / printWidth) * percent) / 100)
}

interface DocxPreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
}

/** A Word document drawn page by page, sanitized, at its print size with page steps and zoom. */
export function DocxPreview({ file, workspaceId }: DocxPreviewProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data
  const [renderError, setRenderError] = useState<string | null>(null)
  const [pageCount, setPageCount] = useState(0)
  const [rendered, setRendered] = useState(false)

  const zoom = useDocumentZoom(frame, (percent, anchorX, anchorY) => {
    const wrapper = hostRef.current?.querySelector<HTMLElement>(WRAPPER_SELECTOR)
    if (!frame || !wrapper) return
    scaleAroundPoint(frame, wrapper, anchorX, anchorY, () => scalePages(wrapper, frame, percent))
  })
  const pages = useDocumentPages(frame, pageCount, PAGE_SELECTOR)

  /** A new document and a resized pane fit the pages again, at the zoom chosen. */
  const fitPages = useEffectEvent(() => {
    const wrapper = hostRef.current?.querySelector<HTMLElement>(WRAPPER_SELECTOR)
    if (frame && wrapper) scalePages(wrapper, frame, zoom.percentRef.current)
  })

  useEffect(() => {
    if (!frame) return
    let debounce: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(() => {
      clearTimeout(debounce)
      debounce = setTimeout(() => fitPages(), RESIZE_DEBOUNCE_MS)
    })
    observer.observe(frame)
    return () => {
      clearTimeout(debounce)
      observer.disconnect()
    }
  }, [frame])

  useEffect(() => {
    const host = hostRef.current
    if (!host || !fileData) return
    let cancelled = false
    const render = async () => {
      try {
        await assertOoxmlPreviewWithinLimits(fileData)
        const { renderAsync } = await import('docx-preview')
        if (cancelled || !hostRef.current) return
        setRenderError(null)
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
        fitPages()
        setPageCount(hostRef.current.querySelectorAll(PAGE_SELECTOR).length)
        setRendered(true)
      } catch (error) {
        if (!cancelled) setRenderError(toError(error).message || 'Failed to render document')
      }
    }
    void render()
    return () => {
      cancelled = true
    }
  }, [fileData])

  const failure = resolvePreviewError(preview.error, renderError)
  if (failure) return <PreviewError label='document' error={failure} />

  return (
    <>
      {rendered && (
        <PreviewControls
          pages={{ ...pages, noun: 'page' }}
          zoom={{ percent: zoom.percent, onChange: zoom.onChange }}
        />
      )}
      <div ref={setFrame} className={frameStyles.frame}>
        <div ref={hostRef} className={styles.host} data-rendered={rendered || undefined} />
      </div>
    </>
  )
}
