'use client'

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { requestJson } from '@/lib/api/client/request'
import {
  createWorkspaceFileCommentThreadContract,
  deleteWorkspaceFileCommentContract,
  editWorkspaceFileCommentContract,
  type FileCommentAnchor,
  type FileCommentThread,
  listWorkspaceFileCommentsContract,
  notifyWorkspaceFileMentionContract,
  replyToWorkspaceFileCommentThreadContract,
  resolveWorkspaceFileCommentThreadContract,
} from '@/lib/api/contracts/workspace-file-comments'

/** Query keys for file comment threads, one list per file. */
export const fileCommentKeys = {
  all: ['workspaceFileComments'] as const,
  lists: () => [...fileCommentKeys.all, 'list'] as const,
  list: (workspaceId: string, fileId: string) =>
    [...fileCommentKeys.lists(), workspaceId, fileId] as const,
}

/** Other people's comments arrive through the file's realtime signal, so a read stays fresh a while. */
const FILE_COMMENTS_STALE_TIME = 30 * 1000
/**
 * How often an open comments panel re-reads the threads. The realtime signal reaches only viewers
 * in the file's collaborative room; a preview that cannot edit collaboratively never joins it.
 */
const FILE_COMMENTS_POLL_INTERVAL_MS = 30 * 1000

async function fetchFileComments(
  workspaceId: string,
  fileId: string,
  signal?: AbortSignal
): Promise<FileCommentThread[]> {
  const data = await requestJson(listWorkspaceFileCommentsContract, {
    params: { id: workspaceId, fileId },
    signal,
  })
  return data.threads
}

/**
 * Every comment thread on a file, oldest first, kept fresh by the file's realtime room and, while
 * `isWatching` (the panel is open), by a periodic re-read for viewers outside that room.
 */
export function useFileComments(
  workspaceId: string,
  fileId: string,
  { isWatching = false }: { isWatching?: boolean } = {}
) {
  return useQuery({
    queryKey: fileCommentKeys.list(workspaceId, fileId),
    queryFn: ({ signal }) => fetchFileComments(workspaceId, fileId, signal),
    enabled: Boolean(workspaceId && fileId),
    staleTime: FILE_COMMENTS_STALE_TIME,
    refetchInterval: isWatching ? FILE_COMMENTS_POLL_INTERVAL_MS : false,
  })
}

interface FileCommentTarget {
  workspaceId: string
  fileId: string
}

/**
 * A mutation on one file's threads. It settles only once the refetched list holds the change, so the
 * panel never shows a posted comment as still pending or a deleted one as still there.
 */
function useThreadMutation<V extends FileCommentTarget, D>(
  mutationFn: (variables: V) => Promise<D>
) {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn,
    onSuccess: (_data, variables) =>
      queryClient.invalidateQueries({
        queryKey: fileCommentKeys.list(variables.workspaceId, variables.fileId),
      }),
  })
}

/** Opens a thread on a passage of a file with its first comment. */
export function useCreateFileCommentThread() {
  return useThreadMutation(
    (variables: FileCommentTarget & { anchor: FileCommentAnchor; body: string }) =>
      requestJson(createWorkspaceFileCommentThreadContract, {
        params: { id: variables.workspaceId, fileId: variables.fileId },
        body: { anchor: variables.anchor, body: variables.body },
      })
  )
}

/** Adds a reply to a thread. */
export function useReplyToFileCommentThread() {
  return useThreadMutation((variables: FileCommentTarget & { threadId: string; body: string }) =>
    requestJson(replyToWorkspaceFileCommentThreadContract, {
      params: { id: variables.workspaceId, fileId: variables.fileId, threadId: variables.threadId },
      body: { body: variables.body },
    })
  )
}

/** Rewords one of the viewer's own comments. */
export function useEditFileComment() {
  return useThreadMutation(
    (variables: FileCommentTarget & { threadId: string; commentId: string; body: string }) =>
      requestJson(editWorkspaceFileCommentContract, {
        params: {
          id: variables.workspaceId,
          fileId: variables.fileId,
          threadId: variables.threadId,
          commentId: variables.commentId,
        },
        body: { body: variables.body },
      })
  )
}

/** Deletes one of the viewer's own comments; deleting a thread's first comment deletes the thread. */
export function useDeleteFileComment() {
  return useThreadMutation(
    (variables: FileCommentTarget & { threadId: string; commentId: string }) =>
      requestJson(deleteWorkspaceFileCommentContract, {
        params: {
          id: variables.workspaceId,
          fileId: variables.fileId,
          threadId: variables.threadId,
          commentId: variables.commentId,
        },
      })
  )
}

/** Resolves a thread, or reopens it with `resolved: false`. */
export function useResolveFileCommentThread() {
  return useThreadMutation(
    (variables: FileCommentTarget & { threadId: string; resolved: boolean }) =>
      requestJson(resolveWorkspaceFileCommentThreadContract, {
        params: {
          id: variables.workspaceId,
          fileId: variables.fileId,
          threadId: variables.threadId,
        },
        body: { resolved: variables.resolved },
      })
  )
}

/** Emails a member who was just tagged in the file's body. */
export function useNotifyFileMention() {
  return useMutation({
    mutationFn: (variables: FileCommentTarget & { userId: string; excerpt: string }) =>
      requestJson(notifyWorkspaceFileMentionContract, {
        params: { id: variables.workspaceId, fileId: variables.fileId },
        body: { userId: variables.userId, excerpt: variables.excerpt },
      }),
  })
}
