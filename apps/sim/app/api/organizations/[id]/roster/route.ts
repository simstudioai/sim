import { getOrganizationRosterContract } from '@/lib/api/contracts/organization'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import {
  defineInternalJsonRoute,
  internalRateLimits,
  internalSessionAuth,
} from '@/lib/api/server/routes'
import { OrganizationMembershipNotFoundError } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  readOrganizationRoster,
  readOrganizationRosterOperation,
} from '@/lib/organizations/application/member-roster'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

/**
 * The cursor's sort label. The roster is ordered by name then email, but the label stays
 * `'email'` so cursors from tabs opened before that change still resume (`readAfter` maps
 * them). Remove after the next release, together with that mapping, and rename it to `'name'`.
 */
const ROSTER_CURSOR_SORT = 'email'

/** A cursor resumes only the roster, search and workspace it was minted for. */
function cursorScope(
  organizationId: string,
  search: string | undefined,
  workspaceId: string | undefined
) {
  return cursorScopeKey(cursorRoute(getOrganizationRosterContract, { id: organizationId }), {
    search,
    workspaceId,
  })
}

export const GET = defineInternalJsonRoute({
  contract: getOrganizationRosterContract,
  auth: internalSessionAuth,
  operation: readOrganizationRosterOperation,
  rateLimit: internalRateLimits.none({
    reason: 'Preserves the existing session-authenticated organization roster read policy',
  }),
  errorPolicy: {
    project(error) {
      if (error instanceof OrganizationMembershipNotFoundError)
        return { status: 403, body: { error: 'Forbidden - Not a member of this organization' } }
      if (error instanceof OrchestrationError && error.code === 'not_found')
        return { status: 404, body: { error: error.message } }
      if (error instanceof OrchestrationError && error.code === 'forbidden')
        return { status: 403, body: { error: error.message } }
      if (error instanceof OrchestrationError && error.code === 'validation')
        return { status: 400, body: { error: error.message } }
      return null
    },
    unhandled: () => ({ status: 500, body: { error: 'Failed to fetch organization roster' } }),
  },
  mapInput: ({ params, query }) => {
    const search = query.search || undefined
    return {
      organizationId: params.id,
      limit: query.limit,
      search,
      workspaceId: query.workspaceId,
      cursorKeys:
        query.limit === undefined
          ? undefined
          : readSortedCursor(
              query.cursor,
              ROSTER_CURSOR_SORT,
              'asc',
              cursorScope(params.id, search, query.workspaceId)
            ),
    }
  },
  useCase: readOrganizationRoster,
  present: ({ nextCursorKeys, ...data }, { input }) => ({
    success: true,
    data,
    ...(input.limit === undefined
      ? {}
      : {
          nextCursor: writeSortedCursor(
            nextCursorKeys,
            ROSTER_CURSOR_SORT,
            'asc',
            cursorScope(input.organizationId, input.search, input.workspaceId)
          ),
        }),
  }),
})
