import {
  documentedSchema,
  RATE_LIMIT_HEADERS,
  RESOURCE_CONFLICT_ERRORS,
  RESOURCE_ERRORS,
  WORKSPACE_API_KEY_DENIED,
} from '@/lib/api/contracts/v2/openapi/shared'
import {
  v2GetRetiredWorkspaceReportContract,
  v2ListRetiredWorkspaceItemsContract,
  v2MoveRetiredWorkspaceItemsContract,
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
  defineOpenApiRoute(
    v2MoveRetiredWorkspaceItemsContract,
    {
      applicationOperation: retiredWorkspaceOperations.moveItems,
      operationId: 'moveRetiredWorkspaceItems',
      summary: 'Move retired workspace items',
      description: `Move files and knowledge bases out of a retired workspace into another workspace of the organization. Each item keeps its identifier and history, lands outside any folder, and belongs to the destination's billing owner; public links to a moved file stop working. Either every item moves or none does, and moving an item again to the same workspace succeeds without changing anything. Returns \`409\` when an item cannot move, with every such item in \`error.details.items\`. Its \`reason\` is \`missing_dependency\` when the item needs something that would stay behind, listed in \`missing\`: a file it displays, which you can add to the same request, or the connected account of a knowledge base connector, which cannot be moved; otherwise \`not_found\`, \`already_moved\`, \`busy\` while a sync or import runs, \`search_index\`, \`source_permissions\` when access follows a connected source, \`too_large\` when the item is too large to move by itself, or \`too_many_documents\` when the knowledge bases in the request hold too many documents together, in which case move them in smaller groups. Links in text, and files named only by a page's own script, are not checked. To keep everything, transfer the whole workspace instead. Returns \`404\` unless the workspace is a retired member workspace of this organization. Requires organization Admin access, or an organization API key with \`retired-workspaces:write\`. ${WORKSPACE_API_KEY_DENIED}`,
      tags: ['Organizations'],
      errors: RESOURCE_CONFLICT_ERRORS,
      success: { description: 'The moved items.', headers: RATE_LIMIT_HEADERS },
    },
    {
      params: documentedSchema(
        v2MoveRetiredWorkspaceItemsContract.params,
        'MoveRetiredWorkspaceItemsParams',
        'Move retired workspace items parameters',
        'Organization and retired workspace identifiers.'
      ),
      query: v2MoveRetiredWorkspaceItemsContract.query,
      body: documentedSchema(
        v2MoveRetiredWorkspaceItemsContract.body,
        'MoveRetiredWorkspaceItemsRequest',
        'Move retired workspace items request',
        'The destination and the items to move.',
        [
          {
            targetWorkspaceId: 'workspace-456',
            items: [
              { kind: 'knowledge_base', id: 'kb-123' },
              { kind: 'file', id: 'file-123' },
            ],
          },
        ]
      ),
      response: documentedSchema(
        v2MoveRetiredWorkspaceItemsContract.response.schema,
        'MoveRetiredWorkspaceItemsResponse',
        'Move retired workspace items response',
        'The moved items, named as they are in the destination.',
        [
          {
            data: {
              workspaceId: 'workspace-123',
              targetWorkspaceId: 'workspace-456',
              items: [
                { kind: 'knowledge_base', id: 'kb-123', name: 'Playbooks' },
                { kind: 'file', id: 'file-123', name: 'Q3 pipeline (2).csv' },
              ],
            },
          },
        ]
      ),
    }
  ),
]
