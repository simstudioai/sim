import { exportPeopleSyncIssuesContract } from '@/lib/api/contracts/people-sync'
import {
  defineInternalBinaryRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { exportPeopleSyncIssues } from '@/lib/people/application/directory-sync'

export const GET = defineInternalBinaryRoute({
  contract: exportPeopleSyncIssuesContract,
  operation: exportPeopleSyncIssues.operation,
  useCase: exportPeopleSyncIssues,
  auth: internalSessionAuth,
  headSafe: false,
  errorPolicy: internalOrchestrationErrorPolicy,
  rateLimit: internalRateLimits.user({ bucketName: 'people-sync-issues-export' }),
  mapInput: ({ params }) => ({ organizationId: params.id }),
  present: ({ csv, truncated }) => ({
    body: csv,
    contentType: 'text/csv; charset=utf-8',
    contentDisposition: `attachment; filename="directory-sync-warnings-${new Date().toISOString().slice(0, 10)}.csv"`,
    headers: { 'Cache-Control': 'no-store', 'X-Export-Truncated': truncated ? '1' : '0' },
  }),
})
