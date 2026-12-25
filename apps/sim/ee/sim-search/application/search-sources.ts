import { requirePrincipalSubjectUserId } from '@sim/auth/principal'
import { db } from '@sim/db'
import { knowledgeBase, knowledgeConnector } from '@sim/db/schema'
import { toRecord } from '@sim/utils/object'
import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm'
import { searchSourceCursorSchema } from '@/lib/api/contracts/knowledge/connectors'
import { cursorScopeKey, type CursorScopeRoute } from '@/lib/api/cursor-binding'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { type ResourceOwner, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import { resolveKnowledgeAccessAvailability } from '@/lib/knowledge/access/availability'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import { resolveKnowledgeOwnerContext } from '@/lib/knowledge/application/contexts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import { describeSearchSource } from '@/lib/knowledge/connectors/source-identity'
import {
  SEARCH_SOURCE_CANDIDATE_PAGE_SIZE,
  SEARCH_SOURCE_PAGE_SIZE,
} from '@/lib/knowledge/constants'
import { listSearchSourceAccess, searchViewer } from '@/lib/knowledge/search/source-access'
import { isOrganizationAdminOrOwner } from '@/lib/workspaces/permissions/utils'
import { getConnectorMeta } from '@/connectors/registry'

export interface ListSearchSourcesInput extends ResourceOwner {
  /** The list endpoint the adapter's cursors belong to; binds every cursor to it. */
  cursorRoute: CursorScopeRoute
  cursor?: string
  connectorId?: string
  connectorType?: string
  excludeConnectorType?: string
  search?: string
}

/** Bounded live source configuration; credentials and account identities remain private. */
export const listSearchSources = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.listSearchSources,
  resolveContext: ({ input }: { input: ListSearchSourcesInput }) =>
    resolveKnowledgeOwnerContext(input),
  async execute({ principal, input, context }) {
    const userId = requirePrincipalSubjectUserId(principal)
    const search = input.search?.trim().toLowerCase() ?? ''
    const connectorType = input.connectorType?.trim()
    const excludeConnectorType = input.excludeConnectorType?.trim()
    const cursorScope = cursorScopeKey(input.cursorRoute, {
      workspaceId: context.workspaceId,
      organizationId: context.organizationId,
      userId: userId,
      search,
      connectorType: connectorType ?? '',
      ...(excludeConnectorType ? { excludeConnectorType } : {}),
      connectorId: input.connectorId ?? '',
      order: 'newest',
    })
    const cursor = (() => {
      if (!input.cursor) return null
      try {
        const parsed = searchSourceCursorSchema.parse(
          JSON.parse(Buffer.from(input.cursor, 'base64url').toString('utf8'))
        )
        if (parsed.scope !== cursorScope) throw new Error('Cursor scope mismatch')
        return parsed
      } catch {
        throw new OrchestrationError(
          'validation',
          'Restart source pagination after changing your filters.'
        )
      }
    })()
    const candidates = await db
      .select({
        id: knowledgeConnector.id,
        createdAt: sql<string>`to_char(${knowledgeConnector.createdAt}, 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"')`,
        knowledgeBaseId: knowledgeConnector.knowledgeBaseId,
        connectorType: knowledgeConnector.connectorType,
        sourceConfig: knowledgeConnector.sourceConfig,
        accessMode: knowledgeConnector.accessMode,
        status: knowledgeConnector.status,
        memberSyncStatus: knowledgeConnector.memberSyncStatus,
      })
      .from(knowledgeConnector)
      .innerJoin(knowledgeBase, eq(knowledgeBase.id, knowledgeConnector.knowledgeBaseId))
      .where(
        and(
          resourceScopeCondition(knowledgeBase, resourceScopeFromOwner(context)),
          eq(knowledgeBase.isSearchIndex, true),
          isNull(knowledgeBase.deletedAt),
          inArray(knowledgeConnector.accessMode, ['admin', 'members']),
          isNull(knowledgeConnector.archivedAt),
          isNull(knowledgeConnector.deletedAt),
          connectorType ? eq(knowledgeConnector.connectorType, connectorType) : undefined,
          excludeConnectorType
            ? ne(knowledgeConnector.connectorType, excludeConnectorType)
            : undefined,
          input.connectorId ? eq(knowledgeConnector.id, input.connectorId) : undefined,
          cursor
            ? or(
                sql`${knowledgeConnector.createdAt} < ${cursor.createdAt}::timestamp`,
                and(
                  sql`${knowledgeConnector.createdAt} = ${cursor.createdAt}::timestamp`,
                  lt(knowledgeConnector.id, cursor.id)
                )
              )
            : undefined
        )
      )
      .orderBy(desc(knowledgeConnector.createdAt), desc(knowledgeConnector.id))
      .limit(SEARCH_SOURCE_CANDIDATE_PAGE_SIZE + 1)
    if (candidates.length === 0) return { sources: [], nextCursor: null }
    const scanned = candidates.slice(0, SEARCH_SOURCE_CANDIDATE_PAGE_SIZE)

    const organizationId = context.organizationId ?? context.workspaceOrganizationId
    const [availability, access, isAdmin] = await Promise.all([
      resolveKnowledgeAccessAvailability(context),
      organizationId ? listSearchSourceAccess(organizationId, searchViewer(principal)) : null,
      organizationId ? isOrganizationAdminOrOwner(userId, organizationId) : false,
    ])
    /** As in the integration list, a member sees a source withheld from them only as not approved. */
    const isApproved = (type: string) => {
      const source = access?.get(type)
      return source ? source.approved && (isAdmin || !source.withheld) : true
    }
    const matches = scanned.filter((row) => {
      const meta = getConnectorMeta(row.connectorType)
      const label = meta
        ? `${meta.name ?? row.connectorType} ${describeSearchSource(meta, row.sourceConfig)}`
        : row.connectorType
      return label.toLowerCase().includes(search)
    })
    const rows = matches.slice(0, SEARCH_SOURCE_PAGE_SIZE)
    const last = matches.length > SEARCH_SOURCE_PAGE_SIZE ? rows.at(-1) : scanned.at(-1)
    const hasMore = matches.length > SEARCH_SOURCE_PAGE_SIZE || candidates.length > scanned.length
    const nextCursor =
      hasMore && last
        ? Buffer.from(
            JSON.stringify({
              createdAt: last.createdAt,
              id: last.id,
              scope: cursorScope,
            })
          ).toString('base64url')
        : null
    if (rows.length === 0) return { sources: [], nextCursor }

    return {
      nextCursor,
      sources: rows.flatMap((row) => {
        const meta = getConnectorMeta(row.connectorType)
        if (row.accessMode !== 'admin' && row.accessMode !== 'members') return []
        const connectionRequired =
          row.accessMode === 'members' || meta?.requiresMemberIdentity === true
        const available =
          Boolean(meta) &&
          (row.accessMode === 'members'
            ? availability.memberScoped
            : availability.sourceMirrored && (!connectionRequired || availability.memberScoped))
        const enabled =
          row.status !== 'paused' &&
          row.status !== 'disabled' &&
          (row.accessMode !== 'members' || row.memberSyncStatus !== 'disabled')
        const source = {
          knowledgeBaseId: row.knowledgeBaseId,
          connectorId: row.id,
          connectorType: row.connectorType,
          sourceDescription: meta ? describeSearchSource(meta, row.sourceConfig) : '',
          accessMode: row.accessMode,
          isGitHubInstallation:
            row.connectorType === 'github' &&
            row.accessMode === 'members' &&
            typeof toRecord(row.sourceConfig).githubRepositoryId === 'string',
          availability: available ? ('available' as const) : ('unavailable' as const),
          enabled,
          ...(access ? { approved: isApproved(row.connectorType) } : {}),
        } as const
        return [source]
      }),
    }
  },
})
