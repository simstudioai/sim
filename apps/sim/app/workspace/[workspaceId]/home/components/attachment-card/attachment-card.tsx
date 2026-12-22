import type { ComponentType, ReactNode } from 'react'
import { OverflowText } from '@sim/emcn'
import { formatFileSize, getFileExtension } from '@/lib/uploads/utils/file'

/** The card box: 240×64 with a hairline border, shared by draft and sent attachments. */
export const ATTACHMENT_CARD_CLASS =
  'relative flex h-16 w-60 max-w-full min-w-0 items-center gap-2 rounded-xl border border-[var(--border)] bg-[var(--bg)] p-2 text-left'

/** "PDF · 1.2 MB": the type and size line under an attachment's name. */
export function describeAttachment(name: string, size: number): string {
  const extension = getFileExtension(name).toUpperCase()
  const sizeLabel = size > 0 ? formatFileSize(size) : ''
  return [extension, sizeLabel].filter(Boolean).join(' · ')
}

interface AttachmentCardContentProps {
  icon: ComponentType<{ className?: string }>
  name: string
  meta?: string
  /** An image or video that covers the icon once it paints. */
  preview?: ReactNode
}

/**
 * An attachment card's content: a 36×44 preview slot, then the name over a muted type line.
 * The host element supplies {@link ATTACHMENT_CARD_CLASS}, so a card can be a button, a lightbox
 * trigger or a static box without restyling.
 */
export function AttachmentCardContent({
  icon: Icon,
  name,
  meta,
  preview,
}: AttachmentCardContentProps) {
  return (
    <>
      <span className='relative flex h-11 w-9 shrink-0 items-center justify-center overflow-hidden rounded-sm text-[var(--text-icon)]'>
        <Icon className='size-4' />
        {preview}
      </span>
      <span className='flex min-w-0 flex-1 flex-col gap-0.5'>
        <OverflowText
          label={name}
          className='text-small leading-[18px] font-medium text-[var(--text-primary)]'
        />
        {meta && (
          <span className='truncate text-caption leading-[18px] text-[var(--text-muted)]'>
            {meta}
          </span>
        )}
      </span>
    </>
  )
}
