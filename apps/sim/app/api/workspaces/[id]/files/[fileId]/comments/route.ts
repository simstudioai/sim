import {
  createWorkspaceFileCommentThreadContract,
  listWorkspaceFileCommentsContract,
} from '@/lib/api/contracts/workspace-file-comments'
import { defineInternalJsonRoute, internalSessionAuth } from '@/lib/api/server/routes'
import {
  fileCommentRateLimits,
  internalFileAnalytics,
  internalFileErrorPolicies,
  toFileCommentThread,
} from '@/lib/workspace-files/api'
import {
  createWorkspaceFileCommentThread,
  listWorkspaceFileComments,
} from '@/lib/workspace-files/application/file-comments'
import { fileOperations } from '@/lib/workspace-files/application/operations'

export const GET = defineInternalJsonRoute({
  contract: listWorkspaceFileCommentsContract,
  auth: internalSessionAuth,
  operation: fileOperations.listComments,
  rateLimit: fileCommentRateLimits.read,
  errorPolicy: internalFileErrorPolicies.concealResourceAuthorization,
  mapInput: ({ params }) => ({ fileId: params.fileId, assertedWorkspaceId: params.id }),
  useCase: listWorkspaceFileComments,
  present: ({ threads }) => ({ threads: threads.map(toFileCommentThread) }),
})

export const POST = defineInternalJsonRoute({
  contract: createWorkspaceFileCommentThreadContract,
  auth: internalSessionAuth,
  operation: fileOperations.postComment,
  rateLimit: fileCommentRateLimits.write,
  errorPolicy: internalFileErrorPolicies.concealResourceAuthorization,
  mapInput: ({ params, body }) => ({
    fileId: params.fileId,
    assertedWorkspaceId: params.id,
    anchor: body.anchor,
    body: body.body,
  }),
  useCase: createWorkspaceFileCommentThread,
  onSuccess: internalFileAnalytics.commentCreated,
  present: ({ thread }) => ({ thread: toFileCommentThread(thread) }),
})
