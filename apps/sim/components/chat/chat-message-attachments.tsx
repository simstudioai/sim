'use client'

import { useState } from 'react'
import { cn, Lightbox } from '@sim/emcn'
import {
  ATTACHMENT_CARD_CLASS,
  ATTACHMENT_CARD_INTERACTIVE_CLASS,
  AttachmentCardContent,
  AttachmentPreviewMedia,
  describeAttachment,
} from '@/components/chat/attachment-card'
import { getDocumentIcon } from '@/components/icons/document-icons'

/** A file sent with a chat message, as every chat surface displays it. */
export interface ChatMessageAttachment {
  id: string
  filename: string
  media_type: string
  size: number
  previewUrl?: string
}

interface ChatMessageAttachmentsProps {
  attachments: ChatMessageAttachment[]
  align?: 'start' | 'end'
  className?: string
}

/** A sent message's attachments, as the same cards the composer shows before sending. */
export function ChatMessageAttachments({
  attachments,
  align = 'end',
  className,
}: ChatMessageAttachmentsProps) {
  if (!attachments.length) return null

  return (
    <div
      className={cn(
        'flex flex-wrap gap-2',
        align === 'end' ? 'justify-end' : 'justify-start',
        className
      )}
    >
      {attachments.map((att) => (
        <SentAttachmentCard key={att.id} attachment={att} />
      ))}
    </div>
  )
}

interface SentAttachmentCardProps {
  attachment: ChatMessageAttachment
}

/** One sent card: an image preview opens in the lightbox, and one that fails shows the icon. */
function SentAttachmentCard({ attachment: att }: SentAttachmentCardProps) {
  const [previewFailed, setPreviewFailed] = useState(false)
  const previewSrc = previewFailed ? undefined : att.previewUrl
  const content = (
    <AttachmentCardContent
      icon={getDocumentIcon(att.media_type, att.filename)}
      name={att.filename}
      meta={describeAttachment(att.filename, att.size)}
      preview={
        previewSrc && (
          <AttachmentPreviewMedia
            src={previewSrc}
            type={att.media_type}
            alt=''
            onError={() => setPreviewFailed(true)}
          />
        )
      }
    />
  )
  if (!previewSrc || att.media_type.startsWith('video/')) {
    return <div className={ATTACHMENT_CARD_CLASS}>{content}</div>
  }
  return (
    <Lightbox src={previewSrc} alt={att.filename}>
      <button
        type='button'
        aria-label={`Preview ${att.filename}`}
        className={cn(ATTACHMENT_CARD_CLASS, ATTACHMENT_CARD_INTERACTIVE_CLASS)}
      >
        {content}
      </button>
    </Lightbox>
  )
}
