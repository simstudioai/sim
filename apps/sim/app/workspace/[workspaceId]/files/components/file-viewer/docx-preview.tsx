'use client'

import { memo, useEffect, useRef, useState } from 'react'
import { cn } from '@sim/emcn'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { assertOoxmlPreviewWithinLimits } from '@/lib/file-parsers/ooxml-preview-guard'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import {
  DOCUMENT_FIND_HIGHLIGHT_CLASS,
  FileFindBar,
  useDocumentFind,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/file-find'
import {
  PREVIEW_LOADING_OVERLAY,
  PreviewError,
  resolvePreviewError,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'
import { PreviewToolbar } from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-toolbar'
import { renderDocx } from '@/app/workspace/[workspaceId]/files/components/file-viewer/render-docx'
import { useDocPreviewBinary } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-doc-preview-binary'
import { usePagedView } from '@/app/workspace/[workspaceId]/files/components/file-viewer/use-paged-view'

const logger = createLogger('DocxPreview')

/** US Letter in CSS px, until the document's own pages are measured. */
const DEFAULT_PAGE_WIDTH = 816

interface ShownDocx {
  pageCount: number
  /** Width of the widest page, so a landscape one among portrait ones is fully visible. */
  pageWidth: number
}

interface DocxPreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
  /** Whether this document claims Cmd/Ctrl+F. */
  enableFind: boolean
}

export const DocxPreview = memo(function DocxPreview({
  file,
  workspaceId,
  enableFind,
}: DocxPreviewProps) {
  const releaseShownRef = useRef(() => {})
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data
  const [renderError, setRenderError] = useState<Error | null>(null)
  const [shown, setShown] = useState<ShownDocx | null>(null)
  const { scrollRef, contentRef, toolbar } = usePagedView({
    pageCount: shown?.pageCount ?? 0,
    contentWidth: shown?.pageWidth ?? DEFAULT_PAGE_WIDTH,
    pagesVersion: shown,
  })
  const find = useDocumentFind(enableFind && shown !== null, contentRef, scrollRef)

  useEffect(() => {
    if (!fileData) return

    const data = fileData
    let cancelled = false

    async function render() {
      try {
        setRenderError(null)
        await assertOoxmlPreviewWithinLimits(data)
        if (cancelled || !contentRef.current) return
        const rendered = await renderDocx(data, contentRef.current)
        if (cancelled || !contentRef.current) {
          rendered.release()
          return
        }
        contentRef.current.replaceChildren(rendered.content)
        releaseShownRef.current()
        releaseShownRef.current = rendered.release
        setShown({
          pageCount: rendered.pages.length,
          pageWidth:
            rendered.pages.reduce((widest, page) => Math.max(widest, page.offsetWidth), 0) ||
            DEFAULT_PAGE_WIDTH,
        })
      } catch (err) {
        if (cancelled) return
        logger.error('DOCX render failed', { error: toError(err).message })
        contentRef.current?.replaceChildren()
        releaseShownRef.current()
        setShown(null)
        setRenderError(toError(err))
      }
    }

    void render()
    return () => {
      cancelled = true
    }
  }, [fileData, contentRef])

  useEffect(() => () => releaseShownRef.current(), [])

  const error = resolvePreviewError(preview.error, renderError)

  return (
    <div className='flex size-full min-h-0 flex-col overflow-hidden bg-[var(--surface-1)]'>
      {shown && error === null && (
        <PreviewToolbar onFind={enableFind ? find.open : undefined} {...toolbar} />
      )}
      <div className='relative flex min-h-0 flex-1 flex-col'>
        {/* Paint containment stops a file's fixed positioning from drawing over the app. */}
        <div
          ref={scrollRef}
          className={cn(
            'relative min-h-0 flex-1 [scrollbar-gutter:stable] overflow-auto bg-[var(--surface-1)] contain-paint',
            DOCUMENT_FIND_HIGHLIGHT_CLASS
          )}
        >
          <FileFindBar find={find} inScroller />
          {!shown && !error && PREVIEW_LOADING_OVERLAY}
          {error !== null && (
            <div className='absolute inset-0 flex'>
              <PreviewError label='document' error={error} />
            </div>
          )}
          {/* The padding `usePagedView` measures from: the page gutter at the sides. */}
          <div className='mx-auto w-max px-4 py-6 md:px-page-inline'>
            {/* Holds only what docx-preview rendered, so the overrides are for its own stylesheet. */}
            <div
              ref={contentRef}
              className='relative [&>.docx-wrapper]:bg-transparent! [&>.docx-wrapper]:p-0! [&>.docx-wrapper>section]:mb-4! [&>.docx-wrapper>section]:rounded-md! [&>.docx-wrapper>section]:shadow-medium! [&>.docx-wrapper>section]:ring-[length:var(--border-width)]! [&>.docx-wrapper>section]:ring-[var(--border)]!'
            />
          </div>
        </div>
      </div>
    </div>
  )
})
