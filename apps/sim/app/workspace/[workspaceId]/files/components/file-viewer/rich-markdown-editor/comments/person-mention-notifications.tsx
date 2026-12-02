'use client'

import { useEffect } from 'react'
import { toast } from '@sim/emcn'
import { truncateAtCodePoint } from '@sim/utils/string'
import type { Editor } from '@tiptap/react'
import { useFileCommentActions } from '@/app/workspace/[workspaceId]/files/components/file-comments'
import { useNotifyFileMention } from '@/hooks/queries/workspace-file-comments'

/** Longest excerpt of the tagged block sent along for the email. */
const EXCERPT_MAX_CHARS = 300

/**
 * Emails a workspace member when the viewer tags them in the open file's body by picking them from
 * the `@` menu. Rendered only where the file offers comments, so editors elsewhere never reach the
 * mutation; renders nothing itself.
 */
interface PersonMentionNotificationsProps {
  editor: Editor
}

/**
 * Emails a member when someone tags them in the document body (never the person tagging). Renders
 * nothing; a child of the editor so the notify mutation's query client is in reach.
 */
export function PersonMentionNotifications({ editor }: PersonMentionNotificationsProps) {
  const actions = useFileCommentActions()
  const { mutate } = useNotifyFileMention()
  const workspaceId = actions?.workspaceId
  const fileId = actions?.fileId
  const currentUserId = actions?.currentUserId ?? null

  useEffect(() => {
    if (!workspaceId || !fileId) return
    editor.storage.mentionMenu.onInsertPerson = (person, excerpt) => {
      if (person.userId === currentUserId) return
      mutate(
        {
          workspaceId,
          fileId,
          userId: person.userId,
          excerpt: truncateAtCodePoint(excerpt.trim(), EXCERPT_MAX_CHARS - 3),
        },
        { onError: () => toast.error(`Could not notify ${person.name}`) }
      )
    }
    return () => {
      editor.storage.mentionMenu.onInsertPerson = null
    }
  }, [editor, workspaceId, fileId, currentUserId, mutate])

  return null
}
