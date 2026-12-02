import type { ReactNode } from 'react'
import { parseCommentBody } from '@/lib/workspace-files/comments/format'

interface CommentBodyProps {
  body: string
  /** Marks the viewer's own mentions so being tagged stands out. */
  currentUserId: string | null
}

/** A comment's text, with each person mention shown as `@Name`. */
export function CommentBody({ body, currentUserId }: CommentBodyProps) {
  const parts: ReactNode[] = []
  let offset = 0
  for (const segment of parseCommentBody(body)) {
    parts.push(
      segment.kind === 'mention' ? (
        <span
          key={offset}
          className={
            segment.userId === currentUserId
              ? 'rounded-[3px] bg-[color-mix(in_srgb,var(--selection)_14%,transparent)] px-0.5 text-[var(--selection)]'
              : 'text-[var(--selection)]'
          }
        >
          @{segment.text}
        </span>
      ) : (
        <span key={offset}>{segment.text}</span>
      )
    )
    offset += segment.text.length + 1
  }
  return (
    <p className='whitespace-pre-wrap break-words text-[var(--text-body)] text-small'>{parts}</p>
  )
}
