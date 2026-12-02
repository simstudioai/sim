'use client'

import { Chip } from '@sim/emcn'
import { MessageSquareText } from '@sim/emcn/icons'
import { useFileCommentsContext } from '@/app/workspace/[workspaceId]/files/components/file-comments/file-comments-context'

/** Opens and closes the comments panel; shows how many threads are still open. */
export function FileCommentsToggle() {
  const comments = useFileCommentsContext()
  if (!comments) return null
  const openCount = comments.threads.filter((thread) => thread.resolvedAt === null).length
  return (
    <Chip
      leftIcon={MessageSquareText}
      active={comments.isPanelOpen}
      aria-label={comments.isPanelOpen ? 'Hide comments' : 'Show comments'}
      aria-pressed={comments.isPanelOpen}
      onClick={() => comments.setPanelOpen(!comments.isPanelOpen)}
    >
      {openCount > 0 ? openCount : 'Comments'}
    </Chip>
  )
}
