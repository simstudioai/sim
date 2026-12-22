import * as React from 'react'
import { cn } from '../../lib/cn'

/** `[letter-spacing:inherit]` — see the note on `INPUT_CLASS`; keep the two in step. */
const TEXTAREA_CLASS =
  'flex w-full touch-manipulation resize-none overflow-auto rounded-md border border-[var(--border)] bg-[var(--surface-5)] px-2 py-2 font-sans text-sm [letter-spacing:inherit] text-[var(--text-primary)] outline-hidden transition-colors placeholder:text-[var(--text-muted)] disabled:cursor-not-allowed disabled:opacity-50 max-md:pointer-coarse:text-md'

/**
 * Minimal textarea component matching the user-input styling.
 * Features a resize handle in the bottom right corner.
 */
const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, ...props }, ref) => (
  <textarea className={cn(TEXTAREA_CLASS, className)} ref={ref} {...props} />
))

Textarea.displayName = 'Textarea'

export { Textarea }
