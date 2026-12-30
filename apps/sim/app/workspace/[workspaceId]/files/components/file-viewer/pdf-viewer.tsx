'use client'

/**
 * Must precede the react-pdf import: pdf.js calls the polyfilled APIs while
 * its module evaluates, which throws on Safari < 17.4 without them.
 */
import '@/lib/core/utils/browser-polyfills'
import { memo, useCallback, useEffect, useMemo, useState } from 'react'
import { cn } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import {
  Document as ReactPdfDocument,
  type DocumentProps,
  PasswordResponses,
  pdfjs,
  type TextContent,
} from 'react-pdf'
import { PdfPageCollector } from '@/lib/file-parsers/pdf-layout'
import { readItemGeometry } from '@/lib/file-parsers/pdf-lines'
import {
  DOCUMENT_FIND_HIGHLIGHT_CLASS,
  FileFindBar,
  useDocumentFind,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-find'
import {
  PDF_PAGE_WIDTH,
  PdfPage,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/pdf-page'
import { PdfPasswordForm } from '@/app/workspace/[workspaceId]/files/components/file-viewer/pdf-password-form'
import {
  PREVIEW_LOADING_OVERLAY,
  PreviewError,
  previewFailureReason,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'
import { PreviewToolbar } from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-toolbar'
import { usePagedView } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-paged-view'
import { useDebounce } from '@/hooks/use-debounce'
import 'react-pdf/dist/Page/AnnotationLayer.css'
import 'react-pdf/dist/Page/TextLayer.css'

/**
 * The worker runs in its own context that browser-polyfills cannot reach, so
 * serve the legacy worker build, which bundles its own polyfills.
 */
pdfjs.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/legacy/build/pdf.worker.min.mjs',
  import.meta.url
).href

const logger = createLogger('PdfViewer')

/** A zoom or resize redraws the pages once it has been still for this long. */
const REDRAW_DELAY_MS = 150
/** Text reaches the pages in batches, so a long document does not render once per page. */
const TEXT_BATCH_PAGES = 25
const US_LETTER_ASPECT_RATIO = 11 / 8.5

type LoadedPdf = Parameters<NonNullable<DocumentProps['onLoadSuccess']>>[0]
type LoadedPdfPage = Awaited<ReturnType<LoadedPdf['getPage']>>

function pageAspectRatio(page: LoadedPdfPage | null): number {
  if (!page) return US_LETTER_ASPECT_RATIO
  const { width, height } = page.getViewport({ scale: 1 })
  return height / width
}

/** Words and lines as the reader sees them: pdf.js leaves some gaps to the items' positions. */
function plainText({ items }: TextContent): string {
  const collector = new PdfPageCollector()
  for (const item of items) {
    if ('str' in item) collector.add(item.str, readItemGeometry(item), item.hasEOL)
  }
  return collector
    .finish()
    .map((line) => line.text)
    .join('\n')
}

interface PdfViewerCoreProps {
  /** The document's bytes. The viewer serves one document: remount it for another. */
  buffer: ArrayBuffer
  filename: string
  /** Whether this document claims Cmd/Ctrl+F. */
  enableFind: boolean
}

export const PdfViewerCore = memo(function PdfViewerCore({
  buffer,
  filename,
  enableFind,
}: PdfViewerCoreProps) {
  const [pdf, setPdf] = useState<LoadedPdf | null>(null)
  /** `null` until every page's size is known; a page that cannot be read holds `null`. */
  const [pages, setPages] = useState<(LoadedPdfPage | null)[] | null>(null)
  const [pageTexts, setPageTexts] = useState<string[]>([])
  const [loadError, setLoadError] = useState<Error | null>(null)
  const [passwordRequest, setPasswordRequest] = useState<{
    submit: (password: string) => void
    isIncorrect: boolean
  } | null>(null)

  const pageCount = pages?.length ?? 0
  const { scrollRef, contentRef, scale, goToPage, toolbar } = usePagedView({
    pageCount,
    contentWidth: PDF_PAGE_WIDTH,
  })
  const find = useDocumentFind(enableFind && pageCount > 0, contentRef, scrollRef)
  /** The first scale applies at once; the debounced one starts from before the panel was measured. */
  const drawnScale = useDebounce(scale, REDRAW_DELAY_MS) || scale

  /**
   * The buffer copy (`slice(0)`) is load-bearing: pdf.js transfers — and
   * detaches — the ArrayBuffer it receives to its worker, so handing over the
   * caller's buffer would leave it unusable on the next render or remount.
   */
  const file = useMemo(() => ({ data: new Uint8Array(buffer.slice(0)) }), [buffer])

  /**
   * Sizes every page before showing the first, so nothing moves under the reader, then reads their
   * text one page at a time, leaving the worker free to draw in between.
   */
  useEffect(() => {
    if (!pdf) return
    let cancelled = false
    async function readPages(loadedPdf: LoadedPdf) {
      const loaded = await Promise.all(
        Array.from({ length: loadedPdf.numPages }, (_, index) =>
          loadedPdf.getPage(index + 1).catch(() => null)
        )
      )
      if (cancelled) return
      setPages(loaded)

      const texts: string[] = []
      for (const page of loaded) {
        const content = await page?.getTextContent().catch(() => null)
        if (cancelled) return
        texts.push(content ? plainText(content) : '')
        if (texts.length % TEXT_BATCH_PAGES === 0 || texts.length === loaded.length) {
          setPageTexts([...texts])
        }
      }
    }
    void readPages(pdf)
    return () => {
      cancelled = true
    }
  }, [pdf])

  /** Stable, because react-pdf hands it to every open page's context. */
  const handleInternalLink = useCallback<NonNullable<DocumentProps['onItemClick']>>(
    ({ pageNumber }) => goToPage(pageNumber),
    [goToPage]
  )

  const releasePage = useCallback((number: number) => pages?.[number - 1]?.cleanup(), [pages])

  return (
    <div className='flex flex-1 flex-col overflow-hidden'>
      {pageCount > 0 && <PreviewToolbar onFind={enableFind ? find.open : undefined} {...toolbar} />}

      <div className='relative flex min-h-0 flex-1 flex-col'>
        <div
          ref={scrollRef}
          className={cn(
            'relative flex-1 [scrollbar-gutter:stable] overflow-auto bg-[var(--surface-1)]',
            DOCUMENT_FIND_HIGHLIGHT_CLASS
          )}
        >
          <FileFindBar find={find} inScroller />
          {!pages && !loadError && !passwordRequest && PREVIEW_LOADING_OVERLAY}
          {loadError && (
            <div className='absolute inset-0 flex'>
              <PreviewError label='PDF' error={previewFailureReason(loadError)} />
            </div>
          )}
          {passwordRequest && (
            <div className='absolute inset-0 flex items-center justify-center p-6'>
              <PdfPasswordForm
                isIncorrect={passwordRequest.isIncorrect}
                onSubmit={passwordRequest.submit}
              />
            </div>
          )}
          {/* The padding `usePagedView` measures from: the page gutter at the sides. */}
          <div className='mx-auto w-max px-4 py-6 md:px-page-inline'>
            <div ref={contentRef} className='relative'>
              <ReactPdfDocument
                file={file}
                loading={null}
                error={null}
                externalLinkTarget='_blank'
                onItemClick={handleInternalLink}
                onPassword={(submit, reason) =>
                  setPasswordRequest({
                    isIncorrect: reason === PasswordResponses.INCORRECT_PASSWORD,
                    submit: (password) => {
                      setPasswordRequest(null)
                      submit(password)
                    },
                  })
                }
                onLoadSuccess={setPdf}
                onLoadError={(error) => {
                  logger.error('PDF load failed', { error: error.message })
                  setLoadError(error)
                }}
              >
                {pages?.map((page, index) => (
                  <PdfPage
                    key={index}
                    number={index + 1}
                    aspectRatio={pageAspectRatio(page)}
                    text={pageTexts[index]}
                    scale={drawnScale}
                    scrollRef={scrollRef}
                    onPutAway={releasePage}
                    label={`${filename} page ${index + 1}`}
                  />
                ))}
              </ReactPdfDocument>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
})
