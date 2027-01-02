'use client'

import { useRef } from 'react'
import { cn } from '@sim/emcn'
import { COMPOSER_EDITOR_CLASSES, SCROLLER_CLASSES } from '@/components/chat/composer/classes'
import {
  GrowingTextarea,
  type GrowingTextareaProps,
} from '@/components/chat/composer/growing-textarea'

type ComposerTextareaProps = Omit<GrowingTextareaProps, 'scrollerRef' | 'compact'>

/**
 * A composer's plain editor, for a chat without mentions: the growing textarea in its capped
 * scroller, boxed like `PromptEditor` so every composer's text sits on the same line.
 */
export function ComposerTextarea({ className, ...props }: ComposerTextareaProps) {
  const scrollerRef = useRef<HTMLDivElement>(null)
  return (
    <div ref={scrollerRef} className={cn(SCROLLER_CLASSES, COMPOSER_EDITOR_CLASSES, className)}>
      <GrowingTextarea {...props} scrollerRef={scrollerRef} />
    </div>
  )
}
