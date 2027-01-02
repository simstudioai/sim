'use client'

import React, { useRef, useState } from 'react'
import {
  Button,
  cn,
  Lightbox,
  scrollFadeAttributes,
  scrollFadeClass,
  Spinner,
  useScrollEdges,
} from '@sim/emcn'
import { TextQuote, X } from '@sim/emcn/icons'
import {
  ATTACHMENT_CARD_CLASS,
  ATTACHMENT_CARD_INTERACTIVE_CLASS,
  AttachmentCardContent,
  AttachmentPreviewMedia,
  describeAttachment,
} from '@/components/chat/attachment-card'
import { getDocumentIcon } from '@/components/icons/document-icons'
import type { ChatQuoteContext } from '@/stores/panel'

/** A file in a chat composer before it is sent. */
export interface ChatDraftAttachment {
  id: string
  name: string
  size: number
  /** MIME type. */
  type: string
  previewUrl?: string
  /** Still uploading: the card shows a spinner; removing it cancels the upload. */
  uploading?: boolean
}

/**
 * Remove button in the card's trailing slot. A touch screen moves it beside the card, with a
 * gutter each side that holds its 44px hit area clear of the card and the next one.
 */
const REMOVE_CLASSES =
  'absolute inset-y-0 right-1 my-auto max-md:pointer-coarse:relative max-md:pointer-coarse:inset-auto max-md:pointer-coarse:mx-2.5'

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
}

function ChipRemoveButton({ label, onRemove }: ChipRemoveButtonProps) {
  return (
    <Button
      type='button'
      variant='quiet'
      size='icon-sm'
      onClick={(e) => {
        e.stopPropagation()
        onRemove()
      }}
      aria-label={label}
      className={REMOVE_CLASSES}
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
  const [previewFailed, setPreviewFailed] = useState(false)
  const lightboxSrc = file.type.startsWith('image/') && !previewFailed ? file.previewUrl : undefined
  const interactive = Boolean(lightboxSrc || onFileClick)
  const previewSrc = previewFailed ? undefined : file.previewUrl

  const cardClass = cn(
    ATTACHMENT_CARD_CLASS,
    CARD_COMPACT_ON_TOUCH,
    CARD_REMOVABLE,
    interactive && ATTACHMENT_CARD_INTERACTIVE_CLASS,
    'max-md:pointer-coarse:flex-1'
  )
  const cardContent = (
    <>
      <AttachmentCardContent
        icon={getDocumentIcon(file.type, file.name)}
        name={file.name}
        meta={describeAttachment(file.name, file.size)}
        preview={
          previewSrc && (
            <AttachmentPreviewMedia
              src={previewSrc}
              type={file.type}
              alt=''
              onError={() => setPreviewFailed(true)}
            />
          )
        }
      />
      {file.uploading && (
        <span className='absolute inset-0 flex items-center justify-center rounded-[inherit] bg-[var(--bg)]/70'>
          <Spinner />
          <span className='sr-only'>Uploading</span>
        </span>
      )}
    </>
  )
  const card = interactive ? (
    <button
      type='button'
      className={cardClass}
      onClick={lightboxSrc || !onFileClick ? undefined : () => onFileClick(file.id)}
      aria-label={`${lightboxSrc ? 'Preview' : 'Open'} ${file.name}${file.uploading ? ', uploading' : ''}`}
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
      <ChipRemoveButton label={`Remove ${file.name}`} onRemove={() => onRemoveFile(file.id)} />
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
        '-mt-0.5 mb-1.5 py-1.5 max-md:pointer-coarse:box-content max-md:pointer-coarse:max-h-25.5 max-md:pointer-coarse:overflow-y-auto max-md:pointer-coarse:overscroll-contain',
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
