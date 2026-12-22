'use client'

import { Check, type ClipboardContent, cn, Duplicate, Tooltip, useCopyToClipboard } from '@sim/emcn'
import {
  MESSAGE_ACTION_BUTTON_CLASS,
  MESSAGE_ACTION_ICON_CLASS,
} from '@/app/workspace/[workspaceId]/components/message-actions/styles'

interface CopyMessageButtonProps {
  /** Read on click, so a long reply is only prepared when someone copies it. */
  getContent: () => ClipboardContent
  /** Layout and visibility only. */
  className?: string
}

export function CopyMessageButton({ getContent, className }: CopyMessageButtonProps) {
  const { copied, copy } = useCopyToClipboard({ resetMs: 1500 })
  return (
    <Tooltip.Root>
      <Tooltip.Trigger asChild>
        <button
          type='button'
          aria-label='Copy message'
          onClick={() => {
            const content = getContent()
            if (content) void copy(content)
          }}
          className={cn(MESSAGE_ACTION_BUTTON_CLASS, className)}
        >
          {copied ? (
            <Check className={MESSAGE_ACTION_ICON_CLASS} />
          ) : (
            <Duplicate className={MESSAGE_ACTION_ICON_CLASS} />
          )}
        </button>
      </Tooltip.Trigger>
      <Tooltip.Content side='top'>{copied ? 'Copied message' : 'Copy message'}</Tooltip.Content>
    </Tooltip.Root>
  )
}
