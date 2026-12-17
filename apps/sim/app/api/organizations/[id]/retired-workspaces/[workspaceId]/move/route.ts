import { moveRetiredWorkspaceItemsContract } from '@/lib/api/contracts/retired-workspaces'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalOrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import { moveRetiredWorkspaceItems } from '@/lib/workspaces/retirement/move/use-case'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export const POST = defineInternalJsonRoute({
  contract: moveRetiredWorkspaceItemsContract,
  auth: internalSessionAuth,
  operation: retiredWorkspaceOperations.moveItems,
  rateLimit: internalRateLimits.none({ reason: 'Session-only move by administrators.' }),
  errorPolicy: internalOrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({
    organizationId: params.id,
    workspaceId: params.workspaceId,
    ...body,
  }),
  useCase: moveRetiredWorkspaceItems,
  present: ({ workspaceId, targetWorkspaceId, items }) => ({
    workspaceId,
    targetWorkspaceId,
    items,
  }),
})
