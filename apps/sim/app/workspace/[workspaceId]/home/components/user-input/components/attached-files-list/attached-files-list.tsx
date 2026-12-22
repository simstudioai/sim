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
import { getFileExtension } from '@/lib/uploads/utils/file'
import type { AttachedFile } from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/copilot/components/user-input/hooks/use-file-attachments'
import type { ChatQuoteContext } from '@/stores/panel'

/** Chrome shared by every chip shape: the resting tint, no border. */
const CHIP_FRAME = 'relative rounded-lg bg-[var(--surface-5)]'

/** Hover layers `--surface-hover` over the resting tint (`tint-hover`), so it shows in both themes. */
const CHIP_SURFACE = `${CHIP_FRAME} cursor-pointer hover-hover:tint-hover`

/** Leading icon of a labelled chip, in the icon column. */
const CHIP_ICON = 'flex shrink-0 items-center text-[var(--text-icon)]'

/** Remove button of a labelled chip: a small button in the chip's trailing slot. */
const INLINE_REMOVE_CLASSES = 'inset-y-0 right-0.5 my-auto size-6 rounded-sm'

/** Remove badge of a media thumbnail, on its corner so the preview stays visible. */
const CORNER_REMOVE_CLASSES = 'top-[2px] right-[2px] size-4'

interface AttachedFilesListProps {
  additionalAttachments?: React.ReactNode
  attachedFiles: AttachedFile[]
  /** Opens a non-image chip. Without it those chips are static labels. */
  onFileClick?: (file: AttachedFile) => void
  onRemoveFile: (id: string) => void
  /** Excerpts of earlier chat messages this message replies to. */
  quotes?: ChatQuoteContext[]
  onRemoveQuote?: (quote: ChatQuoteContext) => void
}

interface ChipRemoveButtonProps {
  label: string
  onRemove: () => void
  disabled?: boolean
  /** Media thumbnails keep a corner badge; labelled chips take a trailing slot. */
  corner?: boolean
}

function ChipRemoveButton({
  label,
  onRemove,
  disabled = false,
  corner = false,
}: ChipRemoveButtonProps) {
  return (
    <button
      type='button'
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        onRemove()
      }}
      aria-label={label}
      className={cn(
        'absolute flex items-center justify-center text-[var(--text-icon)] max-md:pointer-coarse:static max-md:pointer-coarse:size-11 max-md:pointer-coarse:shrink-0',
        corner ? CORNER_REMOVE_CLASSES : INLINE_REMOVE_CLASSES,
        disabled && 'invisible'
      )}
    >
      {corner ? (
        <span className='flex size-4 items-center justify-center rounded-full bg-[var(--bg)]'>
          <X className='size-[10px]' />
        </span>
      ) : (
        <X className='size-[14px]' />
      )}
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
    <div className='group relative h-[30px] max-w-60 min-w-0 max-md:pointer-coarse:flex max-md:pointer-coarse:h-11 max-md:pointer-coarse:items-center'>
      <div
        className={cn(
          CHIP_FRAME,
          'flex size-full items-center gap-2 pr-7 pl-2 max-md:pointer-coarse:min-w-0 max-md:pointer-coarse:flex-1 max-md:pointer-coarse:pr-2'
        )}
      >
        <span className={CHIP_ICON}>
          <TextQuote className='size-4' />
        </span>
        <span className='min-w-0 truncate text-sm text-[var(--text-primary)]'>{quote.text}</span>
      </div>
      {onRemoveQuote && (
        <ChipRemoveButton label='Remove quote' onRemove={() => onRemoveQuote(quote)} />
      )}
    </div>
  )
})

interface AttachedFileChipProps {
  file: AttachedFile
  onFileClick?: (file: AttachedFile) => void
  onRemoveFile: (id: string) => void
}

/**
 * One attachment: media renders as a thumbnail, anything else as a labelled card.
 * Shape keys off the media type, not preview presence — a HEIC has no preview until its
 * server derivative lands, and flipping shape mid-upload would jump the layout.
 */
const AttachedFileChip = React.memo(function AttachedFileChip({
  file,
  onFileClick,
  onRemoveFile,
}: AttachedFileChipProps) {
  const Icon = getDocumentIcon(file.type, file.name)
  const isVideo = file.type.startsWith('video/')
  const isMedia = isVideo || file.type.startsWith('image/')
  const extension = getFileExtension(file.name)
  const [previewFailed, setPreviewFailed] = useState(false)
  const lightboxSrc = file.type.startsWith('image/') && !previewFailed ? file.previewUrl : undefined
  const interactive = Boolean(lightboxSrc || onFileClick)

  const preview = (
    <button
      type='button'
      disabled={!interactive}
      className={cn(
        interactive ? CHIP_SURFACE : CHIP_FRAME,
        'size-full',
        isMedia
          ? 'block overflow-hidden max-md:pointer-coarse:size-12 max-md:pointer-coarse:shrink-0'
          : 'flex items-center gap-2 pr-7 pl-2 max-md:pointer-coarse:min-w-0 max-md:pointer-coarse:flex-1 max-md:pointer-coarse:pr-2'
      )}
      onClick={lightboxSrc || !onFileClick ? undefined : () => onFileClick(file)}
      aria-label={
        lightboxSrc ? `Preview ${file.name}` : interactive ? `Open ${file.name}` : file.name
      }
    >
      {isMedia ? (
        <>
          <span className='absolute inset-0 flex items-center justify-center text-[var(--text-icon)]'>
            <Icon className='size-4' />
          </span>
          {file.previewUrl &&
            !previewFailed &&
            (isVideo ? (
              <video
                src={file.previewUrl}
                muted
                playsInline
                preload='metadata'
                className='relative size-full object-cover'
              />
            ) : (
              <img
                src={file.previewUrl}
                alt={file.name}
                onError={() => setPreviewFailed(true)}
                className='relative size-full object-cover'
              />
            ))}
        </>
      ) : (
        <>
          <span className={CHIP_ICON}>
            <Icon className='size-4' />
          </span>
          <span className='flex min-w-0 items-baseline gap-2'>
            <span className='min-w-0 truncate text-sm text-[var(--text-primary)]'>{file.name}</span>
            {extension && (
              <span className='shrink-0 text-caption text-[var(--text-muted)] uppercase'>
                {extension}
              </span>
            )}
          </span>
        </>
      )}
      {file.uploading && (
        <span className='absolute inset-0 flex items-center justify-center rounded-[inherit] bg-[var(--surface-5)]/70'>
          <Loader className='size-[14px] text-[var(--text-icon)]' animate />
        </span>
      )}
    </button>
  )

  return (
    /* Owns the width cap: it anchors the remove badge, which a max-content button would strand. */
    <div
      className={cn(
        'group relative max-md:pointer-coarse:flex max-md:pointer-coarse:items-center',
        isMedia
          ? 'size-[48px] shrink-0 max-md:pointer-coarse:w-auto'
          : 'h-[30px] max-w-60 min-w-0 max-md:pointer-coarse:h-11'
      )}
    >
      {lightboxSrc ? (
        <Lightbox src={lightboxSrc} alt={file.name}>
          {preview}
        </Lightbox>
      ) : (
        preview
      )}
      <ChipRemoveButton
        label={`Remove ${file.name}`}
        onRemove={() => onRemoveFile(file.id)}
        disabled={file.uploading}
        corner={isMedia}
      />
    </div>
  )
})

const EMPTY_QUOTES: ChatQuoteContext[] = []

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
        '-mt-1.5 py-1.5 max-md:pointer-coarse:box-content max-md:pointer-coarse:max-h-[102px] max-md:pointer-coarse:overflow-y-auto max-md:pointer-coarse:overscroll-contain',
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
