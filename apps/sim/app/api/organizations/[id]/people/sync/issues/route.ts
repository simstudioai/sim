import { previewPeopleSyncIssuesContract } from '@/lib/api/contracts/people-sync'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { previewPeopleSyncIssues } from '@/lib/people/application/directory-sync'

export const GET = defineInternalJsonRoute({
  contract: previewPeopleSyncIssuesContract,
  operation: previewPeopleSyncIssues.operation,
  useCase: previewPeopleSyncIssues,
  auth: internalSessionAuth,
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  rateLimit: internalRateLimits.user({ bucketName: 'people-sync-issues' }),
  mapInput: ({ params }) => ({ organizationId: params.id }),
})
