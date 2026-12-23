import * as React from 'react'
import { cn } from '../../lib/cn'
import { fieldOutlineClass } from '../chip/chrome'

/** `[letter-spacing:inherit]` — see the note on `INPUT_CLASS`; keep the two in step. */
const TEXTAREA_CLASS = `flex w-full touch-manipulation resize-none overflow-auto rounded-lg border border-[var(--border-control)] bg-[var(--surface-2)] px-2 py-2 font-sans text-sm [letter-spacing:inherit] text-[var(--text-primary)] ${fieldOutlineClass} transition-colors placeholder:text-[var(--text-muted)] disabled:cursor-not-allowed disabled:opacity-40 max-md:pointer-coarse:text-md`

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
