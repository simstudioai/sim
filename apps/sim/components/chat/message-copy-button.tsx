'use client'

import { Button, Check, type ClipboardContent, Duplicate, useCopyToClipboard } from '@sim/emcn'

interface MessageCopyButtonProps {
  /** What a click copies; nothing is copied when it returns null. */
  getContent: () => ClipboardContent | null
  /** The button's name; a sent message's copy names itself apart from the reply's. */
  label?: string
}

/**
 * The Copy message button under a reply or a sent message. Its own module, so the public deployed chat can render
 * it without the in-app feedback and fork actions or the stores they load.
 */
export function MessageCopyButton({ getContent, label = 'Copy message' }: MessageCopyButtonProps) {
  const { copied, copy } = useCopyToClipboard()
  return (
    <Button
      variant='quiet'
      size='icon'
      aria-label={copied ? 'Copied' : label}
      onClick={() => {
        const content = getContent()
        if (content) void copy(content)
      }}
      className='pointer-coarse:size-11'
    >
      {copied ? <Check className='size-4' /> : <Duplicate className='size-4' />}
    </Button>
  )
}
