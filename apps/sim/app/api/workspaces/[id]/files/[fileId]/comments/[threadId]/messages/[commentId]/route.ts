import {
  deleteWorkspaceFileCommentContract,
  editWorkspaceFileCommentContract,
} from '@/lib/api/contracts/workspace-file-comments'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import {
  fileCommentRateLimits,
  internalFileErrorPolicies,
  toFileCommentThread,
} from '@/lib/workspace-files/api'
import {
  deleteWorkspaceFileComment,
  editWorkspaceFileComment,
} from '@/lib/workspace-files/application/file-comments'
import { fileOperations } from '@/lib/workspace-files/application/operations'

export const PATCH = defineInternalJsonRoute({
  contract: editWorkspaceFileCommentContract,
  auth: internalSessionAuth,
  operation: fileOperations.changeComment,
  rateLimit: fileCommentRateLimits.write,
  errorPolicy: internalFileErrorPolicies.concealResourceAuthorization,
  mapInput: ({ params, body }) => ({
    fileId: params.fileId,
    assertedWorkspaceId: params.id,
    threadId: params.threadId,
    commentId: params.commentId,
    body: body.body,
  }),
  useCase: editWorkspaceFileComment,
  present: ({ thread }) => ({ thread: toFileCommentThread(thread) }),
})

export const DELETE = defineInternalJsonRoute({
  contract: deleteWorkspaceFileCommentContract,
  auth: internalSessionAuth,
  operation: fileOperations.changeComment,
  rateLimit: fileCommentRateLimits.write,
  errorPolicy: internalFileErrorPolicies.concealResourceAuthorization,
  mapInput: ({ params }) => ({
    fileId: params.fileId,
    assertedWorkspaceId: params.id,
    threadId: params.threadId,
    commentId: params.commentId,
  }),
  useCase: deleteWorkspaceFileComment,
  present: ({ thread }) => ({ thread: thread ? toFileCommentThread(thread) : null }),
})
