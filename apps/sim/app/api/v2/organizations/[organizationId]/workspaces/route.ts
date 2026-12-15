import {
  v2CreateOrganizationWorkspaceContract,
  v2ListOrganizationWorkspacesContract,
} from '@/lib/api/contracts/v2/organizations'
import { cursorRoute, cursorScopeKey } from '@/lib/api/cursor-binding'
import { defineV2JsonRoute, v2ApiKeyAuth, v2RateLimits } from '@/lib/api/server/routes'
import { v2OrganizationErrorPolicy } from '@/lib/api/server/routes/organizations'
import { organizationOperations } from '@/lib/organizations/application/operations'
import { listOrganizationWorkspaces } from '@/lib/organizations/application/reads'
import { createManagedWorkspace } from '@/lib/workspaces/application/create-managed-workspace'
import { readSortedCursor, writeSortedCursor } from '@/app/api/v2/lib/response'

export const GET = defineV2JsonRoute({
  contract: v2ListOrganizationWorkspacesContract,
  operation: organizationOperations.listWorkspaces,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, query }) => ({
    ...params,
    ...query,
    cursorKeys: readSortedCursor(
      query.cursor,
      query.sortBy,
      query.sortOrder,
      cursorScopeKey(cursorRoute(v2ListOrganizationWorkspacesContract, params), {
        search: query.search,
      })
    ),
  }),
  useCase: listOrganizationWorkspaces,
  present: ({ data, nextCursorKeys }, { params, query }) => ({
    data: data,
    nextCursor: writeSortedCursor(
      nextCursorKeys,
      query.sortBy,
      query.sortOrder,
      cursorScopeKey(cursorRoute(v2ListOrganizationWorkspacesContract, params), {
        search: query.search,
      })
    ),
  }),
})

export const POST = defineV2JsonRoute({
  contract: v2CreateOrganizationWorkspaceContract,
  operation: organizationOperations.createWorkspace,
  auth: v2ApiKeyAuth,
  rateLimit: v2RateLimits.publicApi,
  errorPolicy: v2OrganizationErrorPolicy,
  mapInput: ({ params, body }) => ({ ...params, ...body }),
  useCase: createManagedWorkspace,
  present: ({ workspace }) => ({ data: workspace }),
  statusForResult: ({ created }) => (created ? 201 : 200),
})
