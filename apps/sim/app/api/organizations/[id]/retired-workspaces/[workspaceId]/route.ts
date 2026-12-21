import { deleteRetiredWorkspaceContract } from '@/lib/api/contracts/retired-workspaces'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import { deleteRetiredWorkspace } from '@/lib/workspaces/member-workspaces/retired'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export const DELETE = defineInternalJsonRoute({
  contract: deleteRetiredWorkspaceContract,
  auth: internalSessionAuth,
  operation: retiredWorkspaceOperations.delete,
  rateLimit: internalRateLimits.none({ reason: 'Session-only deletion by administrators.' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id, workspaceId: params.workspaceId }),
  useCase: deleteRetiredWorkspace,
  present: () => ({ success: true as const }),
})
