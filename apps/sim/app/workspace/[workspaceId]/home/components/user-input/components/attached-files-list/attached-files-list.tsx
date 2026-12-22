'use client'

import React, { useRef, useState } from 'react'
import {
  cn,
  Lightbox,
  Loader,
  scrollFadeAttributes,
  scrollFadeClass,
  useScrollEdges,
} from '@sim/emcn'
import { TextQuote, X } from '@sim/emcn/icons'
import { getDocumentIcon } from '@/components/icons/document-icons'
import type { AttachedFile } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/copilot/components/user-input/hooks/use-file-attachments'
import type { ChatQuoteContext } from '@/stores/panel'

/** Hovering anywhere on the chip, its remove button included, keeps the chip lit. */
const CHIP_ROW = 'group/chip relative flex min-w-0 shrink-0 items-center'

/** A 30px quiet button: a 16px glyph, then the name. */
const CHIP_FACE =
  'flex h-[30px] w-full min-w-0 items-center gap-1.5 rounded-[6px] px-2 text-left text-sm text-[var(--text-primary)] transition-colors [@media(hover:hover)]:group-hover/chip:bg-[var(--surface-hover)]'

/** The glyph gives way to the remove × drawn in its place. */
const CHIP_GLYPH =
  'flex size-[16px] shrink-0 items-center justify-center overflow-hidden text-[var(--text-icon)]'
const CHIP_GLYPH_REMOVABLE =
  '[@media(hover:hover)]:group-hover/chip:invisible group-has-[:focus-visible]/chip:invisible pointer-coarse:invisible'

interface AttachedFilesListProps {
  additionalAttachments?: React.ReactNode
  attachedFiles: AttachedFile[]
  onFileClick: (file: AttachedFile) => void
  onRemoveFile: (id: string) => void
  /** Excerpts of earlier chat messages this message replies to. */
  quotes?: ChatQuoteContext[]
  onRemoveQuote?: (quote: ChatQuoteContext) => void
}

interface ChipRemoveButtonProps {
  label: string
  onRemove: () => void
}

function ChipRemoveButton({ label, onRemove }: ChipRemoveButtonProps) {
  return (
    <button
      type='button'
      onClick={(e) => {
        e.stopPropagation()
        onRemove()
      }}
      aria-label={label}
      className='absolute top-[3px] left-1 flex size-6 items-center justify-center rounded-[4px] text-[var(--text-icon)] opacity-0 transition-colors group-has-[:focus-visible]/chip:opacity-100 pointer-coarse:opacity-100 pointer-coarse:after:absolute pointer-coarse:after:-inset-[10px] pointer-coarse:after:content-[""] hover-hover:bg-[var(--surface-active)] [@media(hover:hover)]:group-hover/chip:opacity-100'
    >
      <X className='size-[14px]' />
    </button>
  )
}

interface AttachedQuoteChipProps {
  quote: ChatQuoteContext
  onRemoveQuote?: (quote: ChatQuoteContext) => void
}

const AttachedQuoteChip = React.memo(function AttachedQuoteChip({
  quote,
  onRemoveQuote,
}: AttachedQuoteChipProps) {
  return (
    <div className={cn(CHIP_ROW, 'max-w-[280px]')}>
      <div className={CHIP_FACE}>
        <span className={cn(CHIP_GLYPH, onRemoveQuote && CHIP_GLYPH_REMOVABLE)}>
          <TextQuote className='size-[16px]' />
        </span>
        <span className='min-w-0 truncate'>{quote.text}</span>
      </div>
      {onRemoveQuote && (
        <ChipRemoveButton label='Remove quote' onRemove={() => onRemoveQuote(quote)} />
      )}
    </div>
  )
})

interface AttachedFileChipProps {
  file: AttachedFile
  onFileClick: (file: AttachedFile) => void
  onRemoveFile: (id: string) => void
}

/** One attachment: its image (or file glyph) and name; a still image opens in the lightbox. */
const AttachedFileChip = React.memo(function AttachedFileChip({
  file,
  onFileClick,
  onRemoveFile,
}: AttachedFileChipProps) {
  const Icon = getDocumentIcon(file.type, file.name)
  const [previewFailed, setPreviewFailed] = useState(false)
  const lightboxSrc = file.type.startsWith('image/') && !previewFailed ? file.previewUrl : undefined

  const preview = (
    <button
      type='button'
      className={cn(CHIP_FACE, 'cursor-pointer')}
      onClick={lightboxSrc ? undefined : () => onFileClick(file)}
      aria-label={lightboxSrc ? `Preview ${file.name}` : `Open ${file.name}`}
    >
      <span className={cn(CHIP_GLYPH, !file.uploading && CHIP_GLYPH_REMOVABLE)}>
        {lightboxSrc ? (
          <img
            src={lightboxSrc}
            alt=''
            onError={() => setPreviewFailed(true)}
            className='size-full rounded-[3px] object-cover'
          />
        ) : (
          <Icon className='size-[16px]' />
        )}
      </span>
      <span className='min-w-0 truncate'>{file.name}</span>
      {file.uploading && (
        <Loader className='size-[14px] shrink-0 text-[var(--text-icon)]' animate />
      )}
    </button>
  )

  return (
    <div className={cn(CHIP_ROW, 'max-w-[220px]')}>
      {lightboxSrc ? (
        <Lightbox src={lightboxSrc} alt={file.name}>
          {preview}
        </Lightbox>
      ) : (
        preview
      )}
      {!file.uploading && (
        <ChipRemoveButton label={`Remove ${file.name}`} onRemove={() => onRemoveFile(file.id)} />
      )}
    </div>
  )
})

const EMPTY_QUOTES: ChatQuoteContext[] = []

/**
 * The composer's attachments, wrapping above the draft; on touch screens they scroll past two rows.
 * The vertical padding holds the scroll-edge fade, so a fully visible chip is never dimmed.
 */
export const AttachedFilesList = React.memo(function AttachedFilesList({
  attachedFiles,
  additionalAttachments,
  onFileClick,
  onRemoveFile,
  quotes = EMPTY_QUOTES,
  onRemoveQuote,
}: AttachedFilesListProps) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const hasChips = quotes.length > 0 || attachedFiles.length > 0 || Boolean(additionalAttachments)
  const edges = useScrollEdges(scrollRef, { enabled: hasChips })
  if (!hasChips) return null

  return (
    <div
      ref={scrollRef}
      className={cn(
        '-my-1.5 py-1.5 max-md:pointer-coarse:box-content max-md:pointer-coarse:max-h-[62px] max-md:pointer-coarse:overflow-y-auto max-md:pointer-coarse:overscroll-contain',
        (edges.top || edges.bottom) && scrollFadeClass
      )}
      {...scrollFadeAttributes(edges)}
    >
      <div className='flex flex-wrap items-center gap-0.5'>
        {quotes.map((quote) => (
          <AttachedQuoteChip key={quote.label} quote={quote} onRemoveQuote={onRemoveQuote} />
        ))}
        {additionalAttachments}
        {attachedFiles.map((file) => (
          <AttachedFileChip
            key={file.id}
            file={file}
            onFileClick={onFileClick}
            onRemoveFile={onRemoveFile}
          />
        ))}
      </div>
    </div>
  )
})
