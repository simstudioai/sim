'use client'

import {
  memo,
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { Page as ReactPdfPage, type PageProps } from 'react-pdf'

/** Every page is laid out at this width and scaled as a whole, so zooming never rebuilds its layers. */
export const PDF_PAGE_WIDTH = 800
/** The largest canvas Safari on iOS draws; also bounds one page to 64 MiB at any zoom. */
const MAX_CANVAS_PIXELS = 4096 * 4096
/** Pages within one viewport of the visible ones are drawn ahead of the reader. */
const DRAW_AHEAD_MARGIN = '100% 0px'

/** The canvas already shows every other annotation, as it always has. */
const keepLinks: PageProps['filterAnnotations'] = ({ annotations }) =>
  annotations.filter((annotation) => annotation.subtype === 'Link')

interface PdfPageProps {
  number: number
  /** Height over width, from the page's own size. */
  aspectRatio: number
  /** The page's plain text once it has been read, so browser find reaches a page before it opens. */
  text: string | undefined
  /** CSS px on screen per page px, once a zoom or resize has settled. */
  scale: number
  scrollRef: RefObject<HTMLDivElement | null>
  /** Releases what drawing the page cached. */
  onPutAway: (number: number) => void
  label: string
}

/**
 * One page of the document. Its canvas exists only near the viewport. Its text and link layers stay
 * once opened, so a selection can span pages scrolled away.
 */
export const PdfPage = memo(function PdfPage({
  number,
  aspectRatio,
  text,
  scale,
  scrollRef,
  onPutAway,
  label,
}: PdfPageProps) {
  const pageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const previousFrameRef = useRef<HTMLCanvasElement>(null)
  const [visibility, setVisibility] = useState<'unopened' | 'near' | 'away'>('unopened')
  const [hasTextLayer, setHasTextLayer] = useState(false)
  const isNear = visibility === 'near'

  const height = PDF_PAGE_WIDTH * aspectRatio
  const pixelRatio = Math.min(
    window.devicePixelRatio * scale,
    Math.sqrt(MAX_CANVAS_PIXELS / (PDF_PAGE_WIDTH * height))
  )

  useEffect(() => {
    const page = pageRef.current
    if (!page) return
    const observer = new IntersectionObserver(
      (entries) => {
        const entering = entries[entries.length - 1].isIntersecting
        setVisibility((current) =>
          entering ? 'near' : current === 'unopened' ? 'unopened' : 'away'
        )
      },
      { root: scrollRef.current, rootMargin: DRAW_AHEAD_MARGIN }
    )
    observer.observe(page)
    return () => observer.disconnect()
  }, [scrollRef])

  useEffect(() => {
    if (!isNear) return
    return () => onPutAway(number)
  }, [isNear, number, onPutAway])

  const releasePreviousFrame = useCallback(() => {
    const previousFrame = previousFrameRef.current
    if (!previousFrame) return
    previousFrame.width = 0
    previousFrame.height = 0
  }, [])

  /**
   * Keeps the drawn page on screen while react-pdf redraws it at a new density: it clears and hides
   * its canvas first, in an effect, which runs after this layout effect. A canvas that is already
   * hidden is mid-redraw, and the frame kept for it still stands.
   */
  useLayoutEffect(() => {
    const canvas = canvasRef.current
    const previousFrame = previousFrameRef.current
    if (!canvas?.width || !previousFrame || canvas.style.visibility === 'hidden') return
    previousFrame.width = canvas.width
    previousFrame.height = canvas.height
    previousFrame.getContext('2d')?.drawImage(canvas, 0, 0)
  }, [pixelRatio])

  useEffect(() => {
    if (!isNear) releasePreviousFrame()
  }, [isNear, releasePreviousFrame])

  const handleTextLayer = useCallback(() => setHasTextLayer(true), [])

  return (
    <div
      ref={pageRef}
      data-page={number}
      className='relative mb-4 overflow-clip rounded-md bg-[var(--white)] shadow-medium ring-[length:var(--border-width)] ring-[var(--border)]'
      style={{ height }}
    >
      {/* First, so a find that matched here goes on to the same words in the text layer. */}
      {!hasTextLayer && text && (
        <div className='absolute inset-0 overflow-clip text-caption leading-none whitespace-pre-wrap text-transparent [content-visibility:auto]'>
          {text}
        </div>
      )}
      {visibility !== 'unopened' && (
        <ReactPdfPage
          pageNumber={number}
          width={PDF_PAGE_WIDTH}
          /* Without its canvas a page has no height of its own, and would clip its text away. */
          className='h-full overflow-clip! [&_.textLayer]:overflow-clip!'
          renderMode={isNear ? 'canvas' : 'none'}
          devicePixelRatio={pixelRatio}
          canvasRef={canvasRef}
          loading={null}
          filterAnnotations={keepLinks}
          onRenderSuccess={releasePreviousFrame}
          onRenderTextLayerSuccess={handleTextLayer}
          aria-label={label}
        >
          <canvas
            ref={previousFrameRef}
            width={0}
            height={0}
            aria-hidden
            className='pointer-events-none absolute inset-0 z-1 size-full'
          />
        </ReactPdfPage>
      )}
    </div>
  )
})
