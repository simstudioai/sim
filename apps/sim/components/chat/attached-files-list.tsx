'use client'

import React, { useRef, useState } from 'react'
import {
  Button,
  cn,
  focusRingClass,
  Lightbox,
  scrollFadeAttributes,
  scrollFadeClass,
  Spinner,
  useScrollEdges,
} from '@sim/emcn'
import { TextQuote, X } from '@sim/emcn/icons'
import {
  ATTACHMENT_CARD_CLASS,
  AttachmentCardContent,
  describeAttachment,
} from '@/components/chat/attachment-card'
import { getDocumentIcon } from '@/components/icons/document-icons'
import type { ChatQuoteContext } from '@/stores/panel'

/** A file in a chat composer before it is sent. */
interface ChatDraftAttachment {
  id: string
  name: string
  size: number
  /** MIME type. */
  type: string
  previewUrl?: string
  /** Still uploading: the card shows a spinner and can't be removed yet. */
  uploading?: boolean
}

/** Hover layers `--surface-hover` over the card's fill (`tint-hover`), so it shows in both themes. */
const CARD_INTERACTIVE = `cursor-pointer hover-hover:tint-hover ${focusRingClass}`

/** Remove button in the card's trailing slot. */
const REMOVE_CLASSES = 'absolute inset-y-0 right-1 my-auto'

/** Card wrapper: owns the width so the remove button anchors to the card, not the row. */
const CARD_WRAPPER =
  'group relative min-w-0 max-md:pointer-coarse:flex max-md:pointer-coarse:items-center'

/** The card leaves room for the remove button, which a touch screen moves beside it. */
const CARD_REMOVABLE = 'pr-8 max-md:pointer-coarse:pr-2'

/**
 * A phone or narrow touch panel keeps 48px draft cards, so two rows and their gap fill the
 * strip's 102px before it scrolls; the preview slot shrinks with the card.
 */
const CARD_COMPACT_ON_TOUCH =
  'max-md:pointer-coarse:h-12 max-md:pointer-coarse:py-1 max-md:pointer-coarse:[&>span:first-child]:h-10'

const PREVIEW_MEDIA_CLASS = 'absolute inset-0 size-full object-cover'

interface AttachedFilesListProps {
  additionalAttachments?: React.ReactNode
  attachedFiles: ChatDraftAttachment[]
  /** Opens a non-image chip, by id. Without it those chips are static labels. */
  onFileClick?: (id: string) => void
  onRemoveFile: (id: string) => void
  /** Excerpts of earlier chat messages this message replies to. */
  quotes?: ChatQuoteContext[]
  onRemoveQuote?: (quote: ChatQuoteContext) => void
}

interface ChipRemoveButtonProps {
  label: string
  onRemove: () => void
  disabled?: boolean
}

function ChipRemoveButton({ label, onRemove, disabled = false }: ChipRemoveButtonProps) {
  return (
    <Button
      type='button'
      variant='quiet'
      size='icon-sm'
      disabled={disabled}
      onClick={(e) => {
        e.stopPropagation()
        onRemove()
      }}
      aria-label={label}
      className={cn(
        REMOVE_CLASSES,
        'max-md:pointer-coarse:static max-md:pointer-coarse:size-11',
        disabled && 'invisible'
      )}
    >
      <X className='size-4' />
    </Button>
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
    <div className={CARD_WRAPPER}>
      <div
        className={cn(
          ATTACHMENT_CARD_CLASS,
          CARD_COMPACT_ON_TOUCH,
          onRemoveQuote && CARD_REMOVABLE
        )}
      >
        <AttachmentCardContent icon={TextQuote} name={quote.text} meta='Quote' />
      </div>
      {onRemoveQuote && (
        <ChipRemoveButton label='Remove quote' onRemove={() => onRemoveQuote(quote)} />
      )}
    </div>
  )
})

interface AttachedFileChipProps {
  file: ChatDraftAttachment
  onFileClick?: (id: string) => void
  onRemoveFile: (id: string) => void
}

/**
 * One attachment card. Media shows its preview in the card's thumbnail slot; the icon sits
 * beneath it, so a HEIC with no preview until its server derivative lands keeps the same card.
 */
const AttachedFileChip = React.memo(function AttachedFileChip({
  file,
  onFileClick,
  onRemoveFile,
}: AttachedFileChipProps) {
  const isVideo = file.type.startsWith('video/')
  const [previewFailed, setPreviewFailed] = useState(false)
  const lightboxSrc = file.type.startsWith('image/') && !previewFailed ? file.previewUrl : undefined
  const interactive = Boolean(lightboxSrc || onFileClick)
  const showPreview = Boolean(file.previewUrl) && !previewFailed

  const cardClass = cn(
    ATTACHMENT_CARD_CLASS,
    CARD_COMPACT_ON_TOUCH,
    CARD_REMOVABLE,
    interactive && CARD_INTERACTIVE,
    'max-md:pointer-coarse:flex-1'
  )
  const cardContent = (
    <>
      <AttachmentCardContent
        icon={getDocumentIcon(file.type, file.name)}
        name={file.name}
        meta={describeAttachment(file.name, file.size)}
        preview={
          showPreview &&
          (isVideo ? (
            <video
              src={file.previewUrl}
              muted
              playsInline
              preload='metadata'
              className={PREVIEW_MEDIA_CLASS}
            />
          ) : (
            <img
              src={file.previewUrl}
              alt={file.name}
              onError={() => setPreviewFailed(true)}
              className={PREVIEW_MEDIA_CLASS}
            />
          ))
        }
      />
      {file.uploading && (
        <span className='absolute inset-0 flex items-center justify-center rounded-[inherit] bg-[var(--surface-5)]/70'>
          <Spinner />
        </span>
      )}
    </>
  )
  const card = interactive ? (
    <button
      type='button'
      className={cardClass}
      onClick={lightboxSrc || !onFileClick ? undefined : () => onFileClick(file.id)}
      aria-label={lightboxSrc ? `Preview ${file.name}` : `Open ${file.name}`}
    >
      {cardContent}
    </button>
  ) : (
    <div className={cardClass}>{cardContent}</div>
  )

  return (
    <div className={CARD_WRAPPER}>
      {lightboxSrc ? (
        <Lightbox src={lightboxSrc} alt={file.name}>
          {card}
        </Lightbox>
      ) : (
        card
      )}
      <ChipRemoveButton
        label={`Remove ${file.name}`}
        onRemove={() => onRemoveFile(file.id)}
        disabled={file.uploading}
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
        '-mt-0.5 mb-1.5 py-1.5 max-md:pointer-coarse:box-content max-md:pointer-coarse:max-h-[102px] max-md:pointer-coarse:overflow-y-auto max-md:pointer-coarse:overscroll-contain',
        (edges.top || edges.bottom) && scrollFadeClass
      )}
      {...scrollFadeAttributes(edges)}
    >
      <div className='flex flex-wrap items-center gap-2 max-md:pointer-coarse:gap-1.5'>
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
