import { useMemo } from 'react'
import { toast } from '@sim/emcn'
import { truncateAtCodePoint } from '@sim/utils/string'
import { useFileCommentsContext } from '@/app/workspace/[workspaceId]/files/components/file-comments'
import { useNotifyFileMention } from '@/hooks/queries/workspace-file-comments'

/** Longest excerpt of the tagged block sent along for the email. */
const EXCERPT_MAX_CHARS = 300

/**
 * Emails a workspace member when they are tagged in the open file's body. Offered only where the
 * file supports comments and the viewer can edit it; elsewhere returns `undefined`, which keeps
 * people out of the `@` menu altogether.
 */
export function usePersonMentionNotifier():
  | ((person: { userId: string; name: string }, excerpt: string) => void)
  | undefined {
  const comments = useFileCommentsContext()
  const { mutate } = useNotifyFileMention()
  const workspaceId = comments?.workspaceId
  const fileId = comments?.fileId
  const currentUserId = comments?.currentUserId ?? null
  const canEdit = comments?.canEdit ?? false

  return useMemo(() => {
    if (!workspaceId || !fileId || !canEdit) return undefined
    return (person: { userId: string; name: string }, excerpt: string) => {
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
  }, [workspaceId, fileId, canEdit, currentUserId, mutate])
}
