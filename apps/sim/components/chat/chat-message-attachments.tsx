import { cn, focusRingClass, Lightbox } from '@sim/emcn'
import {
  ATTACHMENT_CARD_CLASS,
  AttachmentCardContent,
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

const PREVIEW_MEDIA_CLASS = 'absolute inset-0 size-full object-cover'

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
      {attachments.map((att) => {
        const card = {
          icon: getDocumentIcon(att.media_type, att.filename),
          name: att.filename,
          meta: describeAttachment(att.filename, att.size),
        }
        if (!att.previewUrl) {
          return (
            <div key={att.id} className={ATTACHMENT_CARD_CLASS}>
              <AttachmentCardContent {...card} />
            </div>
          )
        }
        if (att.media_type.startsWith('video/')) {
          return (
            <div key={att.id} className={ATTACHMENT_CARD_CLASS}>
              <AttachmentCardContent
                {...card}
                preview={
                  <video
                    src={att.previewUrl}
                    muted
                    playsInline
                    preload='metadata'
                    className={PREVIEW_MEDIA_CLASS}
                  />
                }
              />
            </div>
          )
        }
        return (
          <Lightbox key={att.id} src={att.previewUrl} alt={att.filename}>
            <button
              type='button'
              aria-label={`Preview ${att.filename}`}
              className={cn(
                ATTACHMENT_CARD_CLASS,
                'cursor-pointer hover-hover:tint-hover',
                focusRingClass
              )}
            >
              <AttachmentCardContent
                {...card}
                preview={<img src={att.previewUrl} alt='' className={PREVIEW_MEDIA_CLASS} />}
              />
            </button>
          </Lightbox>
        )
      })}
    </div>
  )
}
