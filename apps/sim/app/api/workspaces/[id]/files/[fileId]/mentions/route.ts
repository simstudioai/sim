import { notifyWorkspaceFileMentionContract } from '@/lib/api/contracts/workspace-file-comments'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import {
  fileCommentRateLimits,
  internalFileAnalytics,
  internalFileErrorPolicies,
} from '@/lib/workspace-files/api'
import { notifyWorkspaceFileMention } from '@/lib/workspace-files/application/file-comments'
import { fileOperations } from '@/lib/workspace-files/application/operations'

export const POST = defineInternalJsonRoute({
  contract: notifyWorkspaceFileMentionContract,
  auth: internalSessionAuth,
  operation: fileOperations.notifyMention,
  rateLimit: fileCommentRateLimits.mention,
  errorPolicy: internalFileErrorPolicies.concealResourceAuthorization,
  mapInput: ({ params, body }) => ({
    fileId: params.fileId,
    assertedWorkspaceId: params.id,
    userId: body.userId,
    excerpt: body.excerpt,
  }),
  useCase: notifyWorkspaceFileMention,
  onSuccess: internalFileAnalytics.personMentioned,
  present: () => ({ notified: true }),
})
