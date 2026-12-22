import { cn, Lightbox, OverflowText } from '@sim/emcn'
import { getDocumentIcon } from '@/components/icons/document-icons'
import type { ChatMessageAttachment } from '@/app/workspace/[workspaceId]/home/types'

/** A sent file as a 30px tag: its 16px glyph, then its name. */
function FileAttachmentPill(props: { mediaType: string; filename: string }) {
  const Icon = getDocumentIcon(props.mediaType, props.filename)
  return (
    <span className='inline-flex h-[30px] max-w-[220px] min-w-0 items-center gap-1.5 rounded-[6px] bg-[var(--surface-5)] px-2 text-sm text-[var(--text-primary)] dark:bg-[var(--surface-4)]'>
      <Icon className='size-[16px] shrink-0 text-[var(--text-icon)]' />
      <OverflowText label={props.filename} />
    </span>
  )
}

export function ChatMessageAttachments(props: {
  attachments: ChatMessageAttachment[]
  align?: 'start' | 'end'
  className?: string
}) {
  const { attachments, align = 'end', className } = props

  if (!attachments.length) return null

  return (
    <div
      className={cn(
        'flex flex-wrap items-center gap-0.5',
        align === 'end' ? 'justify-end' : 'justify-start',
        className
      )}
    >
      {attachments.map((att) => {
        if (!att.previewUrl) {
          return (
            <FileAttachmentPill key={att.id} mediaType={att.media_type} filename={att.filename} />
          )
        }
        const isVideo = att.media_type.startsWith('video/')
        if (isVideo) {
          const Icon = getDocumentIcon(att.media_type, att.filename)
          return (
            <div
              key={att.id}
              className='relative size-[56px] overflow-hidden rounded-[6px] bg-[var(--surface-5)]'
            >
              <div className='absolute inset-0 flex items-center justify-center text-[var(--text-icon)]'>
                <Icon className='size-[18px]' />
              </div>
              <video
                src={att.previewUrl}
                muted
                playsInline
                preload='metadata'
                className='relative size-full object-cover'
              />
            </div>
          )
        }
        return (
          <Lightbox key={att.id} src={att.previewUrl} alt={att.filename}>
            <button
              type='button'
              aria-label={`Preview ${att.filename}`}
              className='size-[56px] cursor-pointer overflow-hidden rounded-[6px]'
            >
              <img src={att.previewUrl} alt={att.filename} className='size-full object-cover' />
            </button>
          </Lightbox>
        )
      })}
    </div>
  )
}
