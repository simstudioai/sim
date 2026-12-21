import { transferRetiredWorkspaceContract } from '@/lib/api/contracts/retired-workspaces'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import { transferRetiredWorkspace } from '@/lib/workspaces/member-workspaces/retired'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export const POST = defineInternalJsonRoute({
  contract: transferRetiredWorkspaceContract,
  auth: internalSessionAuth,
  operation: retiredWorkspaceOperations.transfer,
  rateLimit: internalRateLimits.none({ reason: 'Session-only transfer by administrators.' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    workspaceId: params.workspaceId,
    userId: body.userId,
  }),
  useCase: transferRetiredWorkspace,
  present: (result) => ({ workspace: result.workspace }),
})
