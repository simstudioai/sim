import type { RefObject, TextareaHTMLAttributes } from 'react'
import { cn } from '@sim/emcn'
import { TEXTAREA_BASE_CLASSES } from '@/components/chat/composer/classes'
import { useAutoSizeTextarea } from '@/hooks/use-auto-size-textarea'

export interface GrowingTextareaProps extends Omit<
  TextareaHTMLAttributes<HTMLTextAreaElement>,
  'value'
> {
  inputRef: RefObject<HTMLTextAreaElement | null>
  scrollerRef: RefObject<HTMLDivElement | null>
  value: string
  maxHeight?: number
  compact?: boolean
}

/** The growing textarea every composer and the Search field type into; hosts add mentions and layout. */
export function GrowingTextarea({
  inputRef,
  scrollerRef,
  value,
  maxHeight,
  compact = false,
  className,
  ...props
}: GrowingTextareaProps) {
  useAutoSizeTextarea({ textareaRef: inputRef, scrollerRef, value, maxHeight })
  return (
    <textarea
      {...props}
      ref={inputRef}
      value={value}
      rows={1}
      className={cn(
        TEXTAREA_BASE_CLASSES,
        compact && '[overflow-wrap:normal] whitespace-pre',
        className
      )}
    />
  )
}
