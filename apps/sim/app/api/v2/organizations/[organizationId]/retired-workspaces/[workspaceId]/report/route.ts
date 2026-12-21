import { v2GetRetiredWorkspaceReportContract } from '@/lib/api/contracts/v2/retired-workspaces'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import { readRetiredWorkspaceReport } from '@/lib/workspaces/member-workspaces/report'

export const GET = defineV2JsonRoute({
  contract: v2GetRetiredWorkspaceReportContract,
  operation: retiredWorkspaceOperations.readReport,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params }) => params,
  useCase: readRetiredWorkspaceReport,
  present: ({ workspace, counts }) => ({
    data: {
      workspaceId: workspace.id,
      name: workspace.name,
      memberUserId: workspace.memberUserId,
      retiredAt: workspace.retiredAt.toISOString(),
      deletesAt: workspace.deletesAt?.toISOString() ?? null,
      deletedAt: workspace.deletedAt?.toISOString() ?? null,
      counts,
    },
  }),
})
