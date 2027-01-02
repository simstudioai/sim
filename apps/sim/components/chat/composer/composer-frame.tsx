'use client'

import { forwardRef, type HTMLAttributes, type MouseEvent, type RefObject } from 'react'
import { cn } from '@sim/emcn'
import { DropOverlay } from '@/components/chat/composer/drop-overlay'

interface ComposerFrameProps extends HTMLAttributes<HTMLDivElement> {
  /** The editor a click on the frame's padding focuses. */
  focusTargetRef: RefObject<HTMLTextAreaElement | null>
  /** A file drag is over the composer: the drop overlay covers it, naming what it takes. */
  dropping?: 'files' | 'images' | false
  /** Layout only (width, stacking). */
  className?: string
}

/**
 * The one composer frame: the `rounded-composer` popup surface with its ambient shadow and padding,
 * the drop overlay, and click-to-focus on its padding. While it is `aria-busy` (a send being
 * prepared) it dims, after a beat so a quick one does not flicker. Every chat composer (workspace and
 * organization chat, the deployed chat, the workflow's test chat) renders its attachments, editor
 * and `ComposerToolbar` inside it.
 */
export const ComposerFrame = forwardRef<HTMLDivElement, ComposerFrameProps>(function ComposerFrame(
  { focusTargetRef, dropping = false, className, onClick, children, ...props },
  ref
) {
  /**
   * Portaled dialogs and menus still bubble clicks through the React tree; they keep focus
   * rather than returning it to the composer.
   */
  const handleClick = (event: MouseEvent<HTMLDivElement>) => {
    onClick?.(event)
    const target = event.target as HTMLElement
    if (target.closest('button, [role="dialog"], [role="menu"], [role="listbox"]')) return
    focusTargetRef.current?.focus()
  }
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions -- a click on the composer's padding focuses its editor, which the keyboard reaches directly
    <div
      {...props}
      ref={ref}
      onClick={handleClick}
      className={cn(
        'relative cursor-text rounded-composer border border-[var(--border)] bg-[var(--surface-popup)] p-3 shadow-ambient transition-opacity duration-150 ease-out aria-busy:opacity-60 aria-busy:delay-150 motion-reduce:transition-none max-md:px-2.5 max-md:py-2 forced-colors:focus-within:border-[color:Highlight]',
        className
      )}
    >
      {children}
      {dropping && <DropOverlay imagesOnly={dropping === 'images'} />}
    </div>
  )
})
