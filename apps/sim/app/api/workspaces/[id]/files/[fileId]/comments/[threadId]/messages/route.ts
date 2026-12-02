import { replyToWorkspaceFileCommentThreadContract } from '@/lib/api/contracts/workspace-file-comments'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import {
  fileCommentRateLimits,
  internalFileAnalytics,
  internalFileErrorPolicies,
  toFileCommentThread,
} from '@/lib/workspace-files/api'
import { replyToWorkspaceFileCommentThread } from '@/lib/workspace-files/application/file-comments'
import { fileOperations } from '@/lib/workspace-files/application/operations'

export const POST = defineInternalJsonRoute({
  contract: replyToWorkspaceFileCommentThreadContract,
  auth: internalSessionAuth,
  operation: fileOperations.postComment,
  rateLimit: fileCommentRateLimits.write,
  errorPolicy: internalFileErrorPolicies.concealResourceAuthorization,
  mapInput: ({ params, body }) => ({
    fileId: params.fileId,
    assertedWorkspaceId: params.id,
    threadId: params.threadId,
    body: body.body,
  }),
  useCase: replyToWorkspaceFileCommentThread,
  onSuccess: internalFileAnalytics.commentReplied,
  present: ({ thread }) => ({ thread: toFileCommentThread(thread) }),
})
