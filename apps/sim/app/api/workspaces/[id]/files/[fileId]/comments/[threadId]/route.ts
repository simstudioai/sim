import { resolveWorkspaceFileCommentThreadContract } from '@/lib/api/contracts/workspace-file-comments'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import {
  fileCommentRateLimits,
  internalFileAnalytics,
  internalFileErrorPolicies,
  toFileCommentThread,
} from '@/lib/workspace-files/api'
import { resolveWorkspaceFileCommentThread } from '@/lib/workspace-files/application/file-comments'
import { fileOperations } from '@/lib/workspace-files/application/operations'

export const PATCH = defineInternalJsonRoute({
  contract: resolveWorkspaceFileCommentThreadContract,
  auth: internalSessionAuth,
  operation: fileOperations.resolveComment,
  rateLimit: fileCommentRateLimits.write,
  errorPolicy: internalFileErrorPolicies.concealResourceAuthorization,
  mapInput: ({ params, body }) => ({
    fileId: params.fileId,
    assertedWorkspaceId: params.id,
    threadId: params.threadId,
    resolved: body.resolved,
  }),
  useCase: resolveWorkspaceFileCommentThread,
  onSuccess: internalFileAnalytics.commentResolved,
  present: ({ thread }) => ({ thread: toFileCommentThread(thread) }),
})
