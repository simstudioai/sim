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

export const fileCommentKeys = {
  all: ['workspaceFileComments'] as const,
  lists: () => [...fileCommentKeys.all, 'list'] as const,
  list: (workspaceId: string, fileId: string) =>
    [...fileCommentKeys.lists(), workspaceId, fileId] as const,
}

/** Other people's comments arrive through the file's realtime signal, so a read stays fresh a while. */
export const FILE_COMMENTS_STALE_TIME = 30 * 1000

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

export function useFileComments(workspaceId: string, fileId: string) {
  return useQuery({
    queryKey: fileCommentKeys.list(workspaceId, fileId),
    queryFn: ({ signal }) => fetchFileComments(workspaceId, fileId, signal),
    enabled: Boolean(workspaceId && fileId),
    staleTime: FILE_COMMENTS_STALE_TIME,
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
function useThreadMutation<V extends FileCommentTarget>(
  mutationFn: (variables: V) => Promise<unknown>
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

export function useCreateFileCommentThread() {
  return useThreadMutation(
    (variables: FileCommentTarget & { anchor: FileCommentAnchor; body: string }) =>
      requestJson(createWorkspaceFileCommentThreadContract, {
        params: { id: variables.workspaceId, fileId: variables.fileId },
        body: { anchor: variables.anchor, body: variables.body },
      })
  )
}

export function useReplyToFileCommentThread() {
  return useThreadMutation((variables: FileCommentTarget & { threadId: string; body: string }) =>
    requestJson(replyToWorkspaceFileCommentThreadContract, {
      params: { id: variables.workspaceId, fileId: variables.fileId, threadId: variables.threadId },
      body: { body: variables.body },
    })
  )
}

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

export function useNotifyFileMention() {
  return useMutation({
    mutationFn: (variables: FileCommentTarget & { userId: string; excerpt: string }) =>
      requestJson(notifyWorkspaceFileMentionContract, {
        params: { id: variables.workspaceId, fileId: variables.fileId },
        body: { userId: variables.userId, excerpt: variables.excerpt },
      }),
  })
}
