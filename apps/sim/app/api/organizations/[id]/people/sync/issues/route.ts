import { listPeopleSyncIssuesContract } from '@/lib/api/contracts/people-sync'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  defineInternalJsonRoute,
  internalOrchestrationErrorPolicy,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { listPeopleSyncIssues } from '@/lib/people/application/directory-sync'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/** A cursor resumes only the issue list of the organization it came from. */
const cursorScope = (id: string) =>
  cursorScopeKey(cursorRoute(listPeopleSyncIssuesContract, { id }))

export const GET = defineInternalJsonRoute({
  contract: listPeopleSyncIssuesContract,
  operation: listPeopleSyncIssues.operation,
  useCase: listPeopleSyncIssues,
  auth: internalSessionAuth,
  errorPolicy: internalOrchestrationErrorPolicy,
  staticResponseHeaders: { 'Cache-Control': 'private, no-store' },
  rateLimit: internalRateLimits.user({ bucketName: 'people-sync-issues' }),
  mapInput: ({ params, query }) => ({
    organizationId: params.id,
    cursorKeys: readSortedCursor(query.cursor, 'section', 'asc', cursorScope(params.id)),
  }),
  present: ({ data, nextCursorKeys }, { input }) => ({
    issues: data,
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      'section',
      'asc',
      cursorScope(input.organizationId)
    ),
  }),
})
