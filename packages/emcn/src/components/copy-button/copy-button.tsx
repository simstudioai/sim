'use client'

import type { MouseEvent } from 'react'
import { useCopyToClipboard } from '../../hooks/use-copy-to-clipboard'
import { Check, Duplicate } from '../../icons'
import { Button } from '../button/button'

interface CopyButtonProps {
  value: string
  /** Names what is copied, in the tooltip and accessible label. @default 'Copy' */
  label?: string
  /**
   * `default` draws the bordered button, which lifts it off content it overlays (a code or JSON
   * viewer). @default 'quiet'
   */
  variant?: 'quiet' | 'default'
  disabled?: boolean
  /** Layout only. */
  className?: string
}

/**
 * The one icon copy button: the round 24px icon button showing the copy mark, then a check once
 * the value is on the clipboard, with a `label` / `Copied` tooltip. A field's trailing copy
 * (`ChipCopyInput`, `SecretReveal`, a password field) is this button. A button that says what it
 * copies in words (`Copy link`) is a labelled `Chip` with the same marks.
 *
 * @example <CopyButton value={apiKey} label='Copy API key' />
 */
export function CopyButton({
  value,
  label = 'Copy',
  variant = 'quiet',
  disabled,
  className,
}: CopyButtonProps) {
  const { copied, copy } = useCopyToClipboard()
  const text = copied ? 'Copied' : label

  return (
    <Button
      type='button'
      variant={variant}
      size='icon-sm'
      aria-label={text}
      disabled={disabled}
      className={className}
      onClick={(event: MouseEvent) => {
        event.stopPropagation()
        void copy(value)
      }}
    >
      {copied ? <Check className='size-3.5' /> : <Duplicate className='size-3.5' />}
    </Button>
  )
}
