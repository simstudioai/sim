'use client'

import { memo, useEffect, useRef, useState } from 'react'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import { assertOoxmlPreviewWithinLimits } from '@/lib/file-parsers/ooxml-preview-guard'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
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
}

export const DocxPreview = memo(function DocxPreview({ file, workspaceId }: DocxPreviewProps) {
  const releaseShownRef = useRef(() => {})
  const preview = useDocPreviewBinary(workspaceId, file)
  const fileData = preview.data
  const [renderError, setRenderError] = useState<string | null>(null)
  const [shown, setShown] = useState<ShownDocx | null>(null)
  const { scrollRef, contentRef, toolbar } = usePagedView({
    pageCount: shown?.pageCount ?? 0,
    contentWidth: shown?.pageWidth ?? DEFAULT_PAGE_WIDTH,
    pagesVersion: shown,
  })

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
        const msg = toError(err).message || 'Failed to render document'
        logger.error('DOCX render failed', { error: msg })
        contentRef.current?.replaceChildren()
        releaseShownRef.current()
        setShown(null)
        setRenderError(msg)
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
    <div className='flex h-full min-h-0 w-full flex-col overflow-hidden bg-[var(--surface-1)]'>
      {error === null && <PreviewToolbar {...toolbar} />}
      {/* Paint containment stops a file's fixed positioning from drawing over the app. */}
      <div
        ref={scrollRef}
        className='relative min-h-0 flex-1 [scrollbar-gutter:stable] overflow-auto bg-[var(--surface-1)] contain-paint'
      >
        {!shown && !error && PREVIEW_LOADING_OVERLAY}
        {error !== null && (
          <div className='absolute inset-0 flex'>
            <PreviewError label='document' error={error} />
          </div>
        )}
        {/* The padding `usePagedView` measures from. */}
        <div className='mx-auto w-max p-6'>
          {/* Holds only what docx-preview rendered, so the overrides are for its own stylesheet. */}
          <div
            ref={contentRef}
            className='relative [&>.docx-wrapper]:bg-transparent! [&>.docx-wrapper]:p-0! [&>.docx-wrapper>section]:mb-4! [&>.docx-wrapper>section]:shadow-medium!'
          />
        </div>
      </div>
    </div>
  )
})
