'use client'

import type { MouseEvent } from 'react'
import { type ClipboardContent, useCopyToClipboard } from '../../hooks/use-copy-to-clipboard'
import { Check, Duplicate } from '../../icons'
import { Button, type ButtonProps } from '../button/button'
import { toast } from '../toast/toast'

interface CopyButtonProps {
  /** What a click copies, or a function read at click time; nothing is copied when it returns null. */
  value: ClipboardContent | (() => ClipboardContent | null)
  /** Names what is copied, in the tooltip and accessible label. @default 'Copy' */
  label?: string
  /**
   * `default` draws the bordered button, which lifts it off content it overlays (a code or JSON
   * viewer). @default 'quiet'
   */
  variant?: 'quiet' | 'default'
  /**
   * `md` is the 28px button beside a chat message's other actions (Good, Bad, Fork).
   * @default 'sm'
   */
  size?: 'sm' | 'md'
  /** Which side sits on the content edge, so the glyph lines up with the text it copies. */
  edge?: 'start' | 'end'
  disabled?: boolean
  /** Why it is disabled, shown as its tooltip. @default 'Nothing to copy' */
  disabledReason?: string
  /** Puts the glyph on the content edge of the row it leads or ends; see `Button`. */
  edge?: ButtonProps['edge']
  /** Reserves a 44px touch target on a phone without enlarging the button; see `Button`. */
  mobileCompact?: boolean
  /** Layout only. */
  className?: string
}

/** `Copy API key` fails as `Couldn't copy API key`; a label that names nothing as `Couldn't copy`. */
function copyFailureTitle(label: string): string {
  return label.startsWith('Copy ') ? `Couldn't copy ${label.slice(5)}` : "Couldn't copy"
}

/**
 * The one icon copy button: the round 24px (28px `md`) icon button showing the copy mark, then a
 * check once the value is on the clipboard, with a `label` / `Copied` tooltip; a refused copy
 * toasts `Couldn't copy …`. A field's trailing copy
 * (`ChipCopyInput`, `SecretReveal`, a password field) is this button. A button that says what it
 * copies in words (`Copy link`) is a labelled `Chip` with the same marks.
 *
 * @example <CopyButton value={apiKey} label='Copy API key' />
 */
export function CopyButton({
  value,
  label = 'Copy',
  variant = 'quiet',
  size = 'sm',
  edge,
  disabled,
  disabledReason = 'Nothing to copy',
  edge,
  mobileCompact,
  className,
}: CopyButtonProps) {
  const { copied, copy } = useCopyToClipboard()
  const text = copied ? 'Copied' : label
  const iconClass = size === 'md' ? 'size-4' : 'size-3.5'

  return (
    <Button
      type='button'
      variant={variant}
      size={size === 'md' ? 'icon' : 'icon-sm'}
      edge={edge}
      aria-label={text}
      disabled={disabled}
      disabledReason={disabledReason}
      edge={edge}
      mobileCompact={mobileCompact}
      className={className}
      onClick={(event: MouseEvent) => {
        event.stopPropagation()
        const content = typeof value === 'function' ? value() : value
        if (!content) return
        void copy(content).then((ok) => {
          if (!ok) toast.error(copyFailureTitle(label))
        })
      }}
    >
      {copied ? <Check className={iconClass} /> : <Duplicate className={iconClass} />}
    </Button>
  )
}
