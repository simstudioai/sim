import { v2MoveRetiredWorkspaceItemsContract } from '@/lib/api/contracts/v2/retired-workspaces'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import { moveRetiredWorkspaceItems } from '@/lib/workspaces/retirement/move/use-case'

export const POST = defineV2JsonRoute({
  contract: v2MoveRetiredWorkspaceItemsContract,
  operation: retiredWorkspaceOperations.moveItems,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: moveRetiredWorkspaceItems,
  present: ({ workspaceId, targetWorkspaceId, items }) => ({
    data: { workspaceId, targetWorkspaceId, items },
  }),
})
