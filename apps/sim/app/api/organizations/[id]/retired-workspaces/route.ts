import { listRetiredWorkspacesContract } from '@/lib/api/contracts/retired-workspaces'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  listRetiredWorkspaces,
  retiredWorkspaceOperations,
} from '@/lib/workspaces/member-workspaces/retired'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export const GET = defineInternalJsonRoute({
  contract: listRetiredWorkspacesContract,
  auth: internalSessionAuth,
  operation: retiredWorkspaceOperations.list,
  rateLimit: internalRateLimits.none({ reason: 'Session-only settings read for administrators.' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: listRetiredWorkspaces,
  present: (workspaces) => ({ workspaces }),
})
