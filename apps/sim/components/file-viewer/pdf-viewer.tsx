'use client'

import '@/lib/core/utils/browser-polyfills'
import 'react-pdf/dist/Page/TextLayer.css'
import { type CSSProperties, memo, useEffect, useMemo, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import { pdfjs, Document as ReactPdfDocument, Page as ReactPdfPage } from 'react-pdf'
import { CONTENTS_DEPTH, type FileHeading } from '@/components/file-viewer/contents-menu'
import frameStyles from '@/components/file-viewer/document-frame.module.css'
import { DocumentFindBar, useDocumentFind } from '@/components/file-viewer/file-find'
import styles from '@/components/file-viewer/pdf-viewer.module.css'
import { PreviewControls } from '@/components/file-viewer/preview-controls'
import { PreviewError } from '@/components/file-viewer/preview-shared'
import { useDocumentPages, useDocumentZoom } from '@/components/file-viewer/preview-zoom'
import { useFadingEdges } from '@/components/file-viewer/use-fading-edges'

const logger = createLogger('PdfViewer')

/** The worker runs where the page's polyfills cannot reach, so it is the self-polyfilling build. */
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  import.meta.url
).href

/** A PDF point is 1/72 inch and a CSS pixel 1/96, so this lays a page out at its print size. */
const CSS_PIXELS_PER_POINT = 96 / 72

/** The largest canvas iOS draws; past it a page zoomed further in is stretched. */
const MAX_CANVAS_PIXELS = 2 ** 24

/** How far past the pane's edges a page is already drawn, so it is ready as it scrolls in. */
const DRAW_MARGIN = '100%'

interface PdfPage {
  number: number
  /** Nothing where the file is damaged there: the page keeps its place and says so. */
  proxy: PDFPageProxy | null
  width: number
  height: number
}

/** Every page with its print size, which a scrollbar and a step need before any of them is drawn. */
async function readPages(pdf: PDFDocumentProxy): Promise<PdfPage[]> {
  const proxies = await Promise.all(
    Array.from({ length: pdf.numPages }, (_, index) => pdf.getPage(index + 1).catch(() => null))
  )
  const first = proxies.find((proxy) => proxy !== null)
  if (!first) throw new Error('This PDF has no pages to show')
  return proxies.map((proxy, index) => {
    const { width, height } = (proxy ?? first).getViewport({ scale: CSS_PIXELS_PER_POINT })
    return { number: index + 1, proxy, width, height }
  })
}

type PdfOutline = Awaited<ReturnType<PDFDocumentProxy['getOutline']>>
type PageReference = Parameters<PDFDocumentProxy['getPageIndex']>[0]

/** A PDF's own outline as headings, each opening the page it points at. Most PDFs have none. */
async function readHeadings(
  pdf: PDFDocumentProxy,
  goTo: (page: number) => void
): Promise<FileHeading[]> {
  const open = async (dest: PdfOutline[number]['dest']) => {
    try {
      const target = typeof dest === 'string' ? await pdf.getDestination(dest) : dest
      const page: number | PageReference | undefined = target?.[0]
      if (page === undefined) return
      goTo((typeof page === 'number' ? page : await pdf.getPageIndex(page)) + 1)
    } catch (error) {
      logger.warn('PDF heading points nowhere', { error: getErrorMessage(error) })
    }
  }
  const flatten = (outline: PdfOutline, level: number): FileHeading[] =>
    level > CONTENTS_DEPTH
      ? []
      : outline.flatMap(({ title, dest, items }) => [
          ...(title.trim() && dest
            ? [{ title: title.trim(), level, onSelect: () => void open(dest) }]
            : []),
          ...flatten(items, level + 1),
        ])
  return flatten((await pdf.getOutline().catch(() => null)) ?? [], 1)
}

/** Frees a canvas at once: Safari counts it against its limit until it is collected. */
function release(canvas: HTMLCanvasElement | null) {
  if (canvas) canvas.width = canvas.height = 0
}

interface DrawingProps {
  page: PDFPageProxy
  /** How wide the page is shown, in CSS pixels. */
  width: number
}

/** A page drawn at the screen's resolution. A sharper drawing takes the last one's place once whole. */
function Drawing({ page, width }: DrawingProps) {
  const hostRef = useRef<HTMLDivElement>(null)
  const drawnRef = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const own = page.getViewport({ scale: 1 })
    const viewport = page.getViewport({
      scale: Math.min(
        (width * window.devicePixelRatio) / own.width,
        Math.sqrt(MAX_CANVAS_PIXELS / (own.width * own.height))
      ),
    })
    const canvas = document.createElement('canvas')
    canvas.width = Math.floor(viewport.width)
    canvas.height = Math.floor(viewport.height)
    const task = page.render({ canvas, viewport })
    task.promise.then(
      () => {
        hostRef.current?.replaceChildren(canvas)
        release(drawnRef.current)
        drawnRef.current = canvas
      },
      (error) => {
        release(canvas)
        if (!(error instanceof pdfjs.RenderingCancelledException))
          logger.error('PDF page failed to draw', {
            page: page.pageNumber,
            error: getErrorMessage(error),
          })
      }
    )
    return () => task.cancel()
  }, [page, width])
  useEffect(() => () => release(drawnRef.current), [])
  return <div ref={hostRef} className={styles.drawing} aria-hidden='true' />
}

interface SheetProps {
  frame: HTMLElement | null
  page: PdfPage
  width: number
  label: string
}

/** One page: its text always, for the browser's find and selection, and its drawing near the pane. */
const Sheet = memo(function Sheet({ frame, page, width, label }: SheetProps) {
  const ref = useRef<HTMLDivElement>(null)
  const [near, setNear] = useState(false)
  useEffect(() => {
    if (!ref.current) return
    const observer = new IntersectionObserver(
      (entries) => setNear(entries[entries.length - 1].isIntersecting),
      { root: frame, rootMargin: DRAW_MARGIN }
    )
    observer.observe(ref.current)
    return () => observer.disconnect()
  }, [frame])
  const size: CSSProperties & Record<'--page-width', number> = {
    width: page.width,
    height: page.height,
    background: 'white',
    '--page-width': page.width,
  }
  return (
    <div ref={ref} data-page='' className={frameStyles.page}>
      <div className={styles.sheet} style={size}>
        {near && page.proxy && <Drawing page={page.proxy} width={width} />}
        <ReactPdfPage
          pageNumber={page.number}
          scale={CSS_PIXELS_PER_POINT}
          renderMode='none'
          loading={null}
          renderTextLayer
          renderAnnotationLayer={false}
          aria-label={label}
        />
      </div>
    </div>
  )
})

interface PdfViewerProps {
  buffer: ArrayBuffer
  filename: string
  /** Whether this document claims Cmd/Ctrl+F. */
  enableFind: boolean
}

/** A PDF's pages, each as wide as the page's column, with page steps and zoom. */
export function PdfViewer({ buffer, filename, enableFind }: PdfViewerProps) {
  const [frame, setFrame] = useState<HTMLDivElement | null>(null)
  const [pdfPages, setPdfPages] = useState<PdfPage[]>([])
  const [headings, setHeadings] = useState<FileHeading[]>([])
  const [loadError, setLoadError] = useState<string | null>(null)

  /** pdf.js transfers, and detaches, the buffer it receives, so it gets its own copy. */
  const file = useMemo(() => ({ data: new Uint8Array(buffer.slice(0)) }), [buffer])

  useFadingEdges(frame)
  const zoom = useDocumentZoom(frame)
  const pages = useDocumentPages(frame, pdfPages.length)
  const find = useDocumentFind(frame, enableFind)

  const fail = (error: unknown) => {
    logger.error('PDF load failed', { error: getErrorMessage(error) })
    setLoadError(getErrorMessage(error, 'Failed to load PDF'))
  }

  const open = async (pdf: PDFDocumentProxy) => {
    try {
      const [read, outline] = await Promise.all([readPages(pdf), readHeadings(pdf, pages.onChange)])
      setPdfPages(read)
      setHeadings(outline)
    } catch (error) {
      /** Leaving the file ends its read halfway, which is no failure. */
      if (!pdf.loadingTask.destroyed) fail(error)
    }
  }

  /** pdf.js asks again until it is answered, so a reader without the password gets out here. */
  const askPassword = (answer: (password: string) => void, reason: number) => {
    const password = window.prompt(
      reason === pdfjs.PasswordResponses.INCORRECT_PASSWORD
        ? 'That password is not right. Enter the password to open this PDF'
        : 'Enter the password to open this PDF'
    )
    if (password === null) setLoadError('This PDF is protected with a password')
    else answer(password)
  }

  if (loadError) return <PreviewError label='PDF' error={loadError} />

  return (
    <>
      {pdfPages.length > 0 && (
        <PreviewControls
          onFind={enableFind ? find.onOpen : undefined}
          headings={headings}
          pages={{ ...pages, noun: 'page' }}
          zoom={{ percent: zoom.percent, onChange: zoom.onChange, onFit: zoom.onFit }}
        />
      )}
      <DocumentFindBar find={find} />
      <div ref={setFrame} className={frameStyles.frame}>
        <ReactPdfDocument
          file={file}
          className={frameStyles.pages}
          loading={null}
          error={null}
          onPassword={askPassword}
          onLoadSuccess={(pdf) => void open(pdf)}
          onLoadError={fail}
        >
          {pdfPages.map((page) => (
            <Sheet
              key={page.number}
              frame={frame}
              page={page}
              width={zoom.settledWidth}
              label={`${filename} page ${page.number}`}
            />
          ))}
        </ReactPdfDocument>
      </div>
    </>
  )
}
