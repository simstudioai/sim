import {
  getInactiveWorkspaceReportContract,
  updateInactiveWorkspaceReportContract,
} from '@/lib/api/contracts/organization-workspaces'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import {
  readInactiveWorkspaceReport,
  setInactiveWorkspaceReport,
} from '@/lib/organizations/application/inactive-workspace-report'

/** Whether owners and admins get the monthly inactive workspace report. */
export const GET = defineInternalJsonRoute({
  contract: getInactiveWorkspaceReportContract,
  auth: internalSessionAuth,
  operation: readInactiveWorkspaceReport.operation,
  rateLimit: internalRateLimits.none({ reason: 'Session-only settings read for administrators.' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params }) => ({ organizationId: params.id }),
  useCase: readInactiveWorkspaceReport,
  present: (setting) => setting,
})

/** Turns the monthly inactive workspace report on or off. */
export const PUT = defineInternalJsonRoute({
  contract: updateInactiveWorkspaceReportContract,
  auth: internalSessionAuth,
  operation: setInactiveWorkspaceReport.operation,
  rateLimit: internalRateLimits.user({ bucketName: 'inactive-workspace-report-set' }),
  errorPolicy: internalOrchestrationErrorPolicy,
  mapInput: ({ params, body }) => ({ organizationId: params.id, enabled: body.enabled }),
  useCase: setInactiveWorkspaceReport,
  present: ({ enabled }) => ({ enabled }),
})
