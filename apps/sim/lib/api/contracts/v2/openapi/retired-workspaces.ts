import {
  documentedSchema,
  RATE_LIMIT_HEADERS,
  RESOURCE_ERRORS,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import {
  v2GetRetiredWorkspaceReportContract,
  v2ListRetiredWorkspaceItemsContract,
} from '@/lib/api/contracts/v2/retired-workspaces'
import { defineOpenApiRoute } from '@/lib/api/openapi/types'
import { retiredWorkspaceOperations } from '@/lib/workspaces/member-workspaces/operations'

const RETIRED_AT = '2026-06-01T09:00:00.000Z'
const DELETES_AT = '2026-08-30T09:00:00.000Z'
const ACCESS =
  'Requires organization Admin access, or an organization API key with `retired-workspaces:read`.'
const NOT_FOUND =
  'Returns `404` unless the workspace is a retired member workspace of this organization; a deleted one still answers, from the record made when it was deleted, until the organization is deleted or its workspaces leave it, as when its subscription ends.'

export const retiredWorkspaceOpenApiRoutes = [
  defineOpenApiRoute(
    v2GetRetiredWorkspaceReportContract,
    {
      applicationOperation: retiredWorkspaceOperations.readReport,
      operationId: 'getRetiredWorkspaceReport',
      summary: 'Get retired workspace report',
      description: `When a member leaves, their member workspace is retired: nothing in it runs, and it is deleted after 90 days, or sooner if an Admin deletes it, unless an Admin transfers it or the member rejoins first. Get what a retired workspace holds, counted by kind, and when it is deleted; list the items of one kind with List retired workspace items. If \`deletedAt\` is set and every count is zero, there is no record of what it held; that does not mean it was empty. ${NOT_FOUND} ${ACCESS} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'The retired workspace report.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2GetRetiredWorkspaceReportContract.params,
        'GetRetiredWorkspaceReportParams',
        'Get retired workspace report parameters',
        'Organization and retired workspace identifiers.'
      ),
      query: v2GetRetiredWorkspaceReportContract.query,
      response: documentedSchema(
        v2GetRetiredWorkspaceReportContract.response.schema,
        'GetRetiredWorkspaceReportResponse',
        'Get retired workspace report response',
        'What the retired workspace holds, counted by kind.',
        [
          {
            data: {
              workspaceId: 'workspace-123',
              name: "Lee's workspace",
              memberUserId: 'user-123',
              retiredAt: RETIRED_AT,
              deletesAt: DELETES_AT,
              deletedAt: null,
              counts: {
                workflow: { pending: 4, moved: 0, deleted: 0 },
                schedule: { pending: 1, moved: 0, deleted: 0 },
                deployment: { pending: 2, moved: 0, deleted: 0 },
                knowledge_base: { pending: 1, moved: 0, deleted: 0 },
                table: { pending: 0, moved: 0, deleted: 0 },
                file: { pending: 12, moved: 0, deleted: 0 },
              },
            },
          },
        ]
      ),
    }
  ),
  defineOpenApiRoute(
    v2ListRetiredWorkspaceItemsContract,
    {
      applicationOperation: retiredWorkspaceOperations.readReport,
      operationId: 'listRetiredWorkspaceItems',
      summary: 'List retired workspace items',
      description: `List one kind of item a retired workspace holds, in name order, with when each was last used and whether it is still there, was moved, or was deleted. ${NOT_FOUND} ${ACCESS} ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_ERRORS,
      success: { description: 'A page of items.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2ListRetiredWorkspaceItemsContract.params,
        'ListRetiredWorkspaceItemsParams',
        'List retired workspace items parameters',
        'Organization and retired workspace identifiers.'
      ),
      query: documentedSchema(
        v2ListRetiredWorkspaceItemsContract.query,
        'ListRetiredWorkspaceItemsQuery',
        'List retired workspace items query',
        'The kind of item, sorting and pagination controls.'
      ),
      response: documentedSchema(
        v2ListRetiredWorkspaceItemsContract.response.schema,
        'ListRetiredWorkspaceItemsResponse',
        'List retired workspace items response',
        'A page of items of one kind.',
        [
          {
            data: [
              {
                kind: 'file',
                id: 'file-123',
                name: 'Q3 pipeline.csv',
                status: 'pending',
                movedTo: null,
                createdAt: RETIRED_AT,
                lastUsedAt: null,
                usage: 'not_tracked',
                deletesAt: DELETES_AT,
                sizeBytes: 48213,
                contentType: 'text/csv',
              },
            ],
            nextCursor: null,
          },
        ]
      ),
    }
  ),
]
