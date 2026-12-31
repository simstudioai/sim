import { getRetiredWorkspaceReportContract } from '@/lib/api/contracts/retired-workspaces'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { internalOrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'
import { readRetiredWorkspaceReport } from '@/lib/workspaces/member-workspaces/report'

export const dynamic = 'force-dynamic'
export const runtime = 'nodejs'

export const GET = defineInternalJsonRoute({
  contract: getRetiredWorkspaceReportContract,
  auth: internalSessionAuth,
  operation: retiredWorkspaceOperations.readReport,
  rateLimit: internalRateLimits.none({ reason: 'Session-only settings read for administrators.' }),
  errorPolicy: internalOrganizationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  mapInput: ({ params }) => ({ organizationId: params.id, workspaceId: params.workspaceId }),
  useCase: readRetiredWorkspaceReport,
  present: ({ workspace, counts }) => ({
    workspace: {
      id: workspace.id,
      name: workspace.name,
      member: workspace.member,
      retiredAt: workspace.retiredAt.toISOString(),
      deletesAt: workspace.deletesAt?.toISOString() ?? null,
      deletedAt: workspace.deletedAt?.toISOString() ?? null,
    },
    counts,
  }),
})
