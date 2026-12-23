'use client'

import { memo, useState } from 'react'
import { cn, scrollFadeAttributes, scrollFadeClass, Tooltip, useScrollEdges } from '@sim/emcn'
import { ZipListingError } from '@/lib/uploads/client/zip-listing'
import type { WorkspaceFileRecord } from '@/lib/uploads/contexts/workspace'
import { formatFileSize } from '@/lib/uploads/utils/file'
import {
  PreviewError,
  PreviewLoadingFrame,
  PreviewNotice,
  resolvePreviewError,
  UnsupportedPreview,
} from '@/app/workspace/[workspaceId]/files/components/file-viewer/preview-shared'
import { useWorkspaceZipListing } from '@/hooks/queries/workspace-files'

/** Rows rendered at once; an archive can hold tens of thousands of files. */
const MAX_LISTED_FILES = 1000

interface ArchivePreviewProps {
  file: WorkspaceFileRecord
  workspaceId: string
}

/**
 * The files inside a zip archive, with their sizes, read from its table of contents. Nothing is
 * extracted: the list is for seeing what the archive holds before downloading it.
 */
export const ArchivePreview = memo(function ArchivePreview({
  file,
  workspaceId,
}: ArchivePreviewProps) {
  const listing = useWorkspaceZipListing(workspaceId, file.id, file.key, file.size)
  const [listElement, setListElement] = useState<HTMLUListElement | null>(null)
  const listEdges = useScrollEdges(listElement)

  if (listing.error instanceof ZipListingError) {
    return (
      <UnsupportedPreview
        name={file.name}
        reason={`${listing.error.message} Download it to see what it holds.`}
      />
    )
  }
  const error = resolvePreviewError(listing.error, null)
  if (error) return <PreviewError label='archive' error={error} />
  if (listing.isLoading || !listing.data) {
    return <PreviewLoadingFrame className='min-h-0 flex-1' />
  }

  const { files, truncated } = listing.data
  const shown = files.slice(0, MAX_LISTED_FILES)

  return (
    <div className='flex min-h-0 flex-1 flex-col overflow-hidden'>
      {(truncated || files.length > shown.length) && (
        <PreviewNotice>
          Showing the first {shown.length.toLocaleString()} files. Download the archive to see the
          rest.
        </PreviewNotice>
      )}
      {!truncated && (
        <p className='shrink-0 border-b border-[var(--border)] px-4 py-2 text-sm text-[var(--text-muted)]'>
          {`${files.length.toLocaleString()} ${files.length === 1 ? 'file' : 'files'} · ${formatFileSize(
            files.reduce((total, entry) => total + entry.size, 0)
          )} unpacked`}
        </p>
      )}
      <ul
        ref={setListElement}
        className={cn(scrollFadeClass, 'min-h-0 flex-1 overflow-auto py-1')}
        {...scrollFadeAttributes(listEdges)}
      >
        {shown.map((entry, index) => {
          const slash = entry.path.lastIndexOf('/')
          return (
            <li
              key={`${index}:${entry.path}`}
              className='flex items-baseline justify-between gap-4 px-4 py-1 text-control'
            >
              <Tooltip.Root>
                <Tooltip.Trigger asChild>
                  <span className='flex min-w-0'>
                    <span className='min-w-0 truncate text-[var(--text-muted)]'>
                      {entry.path.slice(0, slash + 1)}
                    </span>
                    <span className='max-w-full min-w-0 shrink-0 truncate text-[var(--text-primary)]'>
                      {entry.path.slice(slash + 1)}
                    </span>
                  </span>
                </Tooltip.Trigger>
                <Tooltip.Content>{entry.path}</Tooltip.Content>
              </Tooltip.Root>
              <span className='shrink-0 text-[var(--text-muted)] tabular-nums'>
                {formatFileSize(entry.size)}
              </span>
            </li>
          )
        })}
      </ul>
    </div>
  )
})
