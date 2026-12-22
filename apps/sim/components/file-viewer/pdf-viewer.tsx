'use client'

import '@/lib/core/utils/browser-polyfills'
import 'react-pdf/dist/Page/TextLayer.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { pdfjs, Document as ReactPdfDocument, Page as ReactPdfPage } from 'react-pdf'
import frameStyles from '@/components/file-viewer/document-frame.module.css'
import styles from '@/components/file-viewer/pdf-viewer.module.css'
import { PreviewControls } from '@/components/file-viewer/preview-controls'
import { PreviewError } from '@/components/file-viewer/preview-shared'
import {
  scaleAroundPoint,
  useDocumentPages,
  useDocumentZoom,
} from '@/components/file-viewer/preview-zoom'

const logger = createLogger('PdfViewer')

/** The worker runs where the page's polyfills cannot reach, so it is the self-polyfilling build. */
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  import.meta.url
).href

/** A PDF point is 1/72 inch and a CSS pixel 1/96, so this draws a page at its print size. */
const CSS_PIXELS_PER_POINT = 96 / 72
const RESIZE_DEBOUNCE_MS = 150
const ZOOM_SETTLE_MS = 200

/** The most device pixels drawn per CSS pixel: a print page stays inside the largest canvas iOS draws. */
const MAX_PIXEL_RATIO = 4

/** How far past the pane's edges a page is already drawn sharp, so it is ready as it scrolls in. */
const SHARP_MARGIN = '50%'

interface PdfViewerProps {
  buffer: ArrayBuffer
  filename: string
}

interface LoadedPdf {
  pageCount: number
  /** The first page's print width; every page is drawn as wide. */
  printWidth: number
}

interface SharpPageProps {
  frame: HTMLElement | null
  pageNumber: number
  width: number
  percent: number
}

/** A page drawn over its first drawing at the zoom's own scale, while it is in view. */
function SharpPage({ frame, pageNumber, width, percent }: SharpPageProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [inView, setInView] = useState(false)
  useEffect(() => {
    if (!ref.current) return
    const observer = new IntersectionObserver(
      (entries) => setInView(entries[entries.length - 1].isIntersecting),
      { root: frame, rootMargin: SHARP_MARGIN }
    )
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [frame])
  return (
    <div ref={ref} className={styles.sharp} aria-hidden='true'>
      {inView && (
        <ReactPdfPage
          pageNumber={pageNumber}
          width={width}
          devicePixelRatio={Math.min((window.devicePixelRatio * percent) / 100, MAX_PIXEL_RATIO)}
          className={styles.clear}
          loading={null}
          renderTextLayer={false}
          renderAnnotationLayer={false}
        />
      )}
    </div>
  )
}

/**
 * A PDF's pages at their print size, or fitted to the pane where it is narrower. Zoom scales them
 * around the pointer. Text is selectable through pdf.js's text layer.
 */
export function PdfViewer({ buffer, filename }: PdfViewerProps) {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const pagesRef = useRef<HTMLDivElement>(null)
  const [available, setAvailable] = useState(0)
  const [pdf, setPdf] = useState<LoadedPdf | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  /** pdf.js transfers, and detaches, the buffer it receives, so it gets its own copy. */
  const file = useMemo(() => ({ data: new Uint8Array(buffer.slice(0)) }), [buffer])

  /**
   * The first measurement applies at once; later ones (a resizing pane) are debounced, since each
   * width change re-rasterises every page.
   */
  useEffect(() => {
    if (!frame) return
    let measured = false
    let debounce: ReturnType<typeof setTimeout> | undefined
    const observer = new ResizeObserver(([entry]) => {
      const { width } = entry.contentRect
      /** A hidden pane measures nothing, which would drop the pages and the zoom set on them. */
      if (width <= 0) return
      if (!measured) {
        measured = true
        setAvailable(width)
        return
      }
      clearTimeout(debounce)
      debounce = setTimeout(() => setAvailable(width), RESIZE_DEBOUNCE_MS)
    })
    observer.observe(frame)
    return () => {
      clearTimeout(debounce)
      observer.disconnect()
    }
  }, [frame])

  const zoom = useDocumentZoom(frame, (percent, anchorX, anchorY) => {
    const pages = pagesRef.current
    if (!frame || !pages) return
    /** Set on the element, as the wheel moves it every frame. */
    scaleAroundPoint(frame, pages, anchorX, anchorY, () => {
      pages.style.zoom = String(percent / 100)
    })
  })
  const drawn = available > 0 ? pdf : null
  const pages = useDocumentPages(frame, drawn?.pageCount ?? 0, '[data-page]')

  /** Zooming stretches the pages as drawn; once it rests, the ones in view are drawn over at its scale. */
  const [settledPercent, setSettledPercent] = useState(100)
  useEffect(() => {
    const settle = setTimeout(() => setSettledPercent(zoom.percent), ZOOM_SETTLE_MS)
    return () => clearTimeout(settle)
  }, [zoom.percent])
  const width = drawn ? Math.min(available, drawn.printWidth) : 0

  if (loadError) return <PreviewError label='PDF' error={loadError} />

  return (
    <>
      {drawn && (
        <PreviewControls
          pages={{ ...pages, noun: 'page' }}
          zoom={{ percent: zoom.percent, onChange: zoom.onChange }}
        />
      )}
      <div ref={setFrame} className={frameStyles.frame}>
        <ReactPdfDocument
          file={file}
          className={styles.document}
          loading={null}
          error={null}
          onLoadSuccess={async (document) => {
            try {
              const page = await document.getPage(1)
              setPdf({
                pageCount: document.numPages,
                printWidth: page.getViewport({ scale: CSS_PIXELS_PER_POINT }).width,
              })
              setLoadError(null)
            } catch (error) {
              setLoadError(toError(error).message || 'Failed to load PDF')
            }
          }}
          onLoadError={(error) => {
            logger.error('PDF load failed', { error: error.message })
            setLoadError(error.message || 'Failed to load PDF')
          }}
        >
          {drawn && (
            <div
              ref={(element) => {
                pagesRef.current = element
                /** A zoom made while the document loaded had no pages to scale. */
                if (element) element.style.zoom = String(zoom.percentRef.current / 100)
              }}
              className={styles.pages}
            >
              {Array.from({ length: drawn.pageCount }, (_, index) => (
                <div key={index} data-page={index + 1} className={styles.page}>
                  <ReactPdfPage
                    pageNumber={index + 1}
                    width={width}
                    loading={null}
                    renderTextLayer
                    renderAnnotationLayer={false}
                    aria-label={`${filename} page ${index + 1}`}
                  />
                  {settledPercent > 100 && (
                    <SharpPage
                      frame={frame}
                      pageNumber={index + 1}
                      width={width}
                      percent={settledPercent}
                    />
                  )}
                </div>
              ))}
            </div>
          )}
        </ReactPdfDocument>
      </div>
    </>
  )
}
