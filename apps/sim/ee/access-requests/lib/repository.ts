import { permissionAccessRequest, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { escapeLikePattern } from '@sim/utils/string'
import { and, count, desc, eq, ilike, or, type SQL } from 'drizzle-orm'
import {
  keysetColumns,
  keysetPage,
  listOrderBy,
  resumeKeyset,
  textKey,
  timestampKey,
} from '@/lib/api/list-query'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import {
  storedAccessRequestContextSchema,
  storedAccessRequestTargetSchema,
} from '@/ee/access-requests/lib/schemas'
import type {
  AccessRequestList,
  AccessRequestPaging,
  AccessRequestParty,
  AccessRequestRecord,
} from '@/ee/access-requests/lib/types'

const logger = createLogger('AccessRequestRepository')

export type StoredAccessRequest = typeof permissionAccessRequest.$inferSelect

export async function loadStoredAccessRequest(
  executor: DbOrTx,
  organizationId: string,
  requestId: string,
  forUpdate = false
): Promise<StoredAccessRequest> {
  const query = executor
    .select()
    .from(permissionAccessRequest)
    .where(
      and(
        eq(permissionAccessRequest.id, requestId),
        eq(permissionAccessRequest.organizationId, organizationId)
      )
    )
  const [row] = forUpdate ? await query.for('update').limit(1) : await query.limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Access request not found')
  return row
}

/** A stored request's target; one this version cannot read is treated as not found. */
export function readAccessRequestTarget(row: Pick<StoredAccessRequest, 'id' | 'target'>) {
  const target = storedAccessRequestTargetSchema.safeParse(row.target)
  if (!target.success) {
    logger.warn('Refused an access request with an unreadable target', { requestId: row.id })
    throw new OrchestrationError('not_found', 'Access request not found')
  }
  return target.data
}

export async function presentAccessRequest(
  executor: DbOrTx,
  row: StoredAccessRequest
): Promise<AccessRequestRecord> {
  const [requester] = await executor
    .select({ id: user.id, name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, row.requesterId))
    .limit(1)
  const record = requester ? projectAccessRequest(row, requester) : null
  if (!record) throw new OrchestrationError('not_found', 'Access request not found')
  return record
}

type AccessRequestPresentation = Pick<
  StoredAccessRequest,
  | 'id'
  | 'organizationId'
  | 'workspaceId'
  | 'target'
  | 'targetLabel'
  | 'reason'
  | 'status'
  | 'decisionReason'
  | 'createdAt'
  | 'decidedAt'
  | 'groupName'
  | 'filedByKind'
  | 'filedByUserId'
  | 'filedByApiKeyId'
  | 'filedByName'
  | 'decidedByKind'
  | 'decidedBy'
  | 'decidedByApiKeyId'
  | 'decidedByName'
  | 'requestContext'
>

function projectParty(
  kind: AccessRequestPresentation['filedByKind'],
  userId: string | null,
  apiKeyId: string | null,
  name: string | null
): AccessRequestParty | null {
  if (!kind || name === null) return null
  return { kind, id: kind === 'user' ? userId : apiKeyId, name }
}

/**
 * The request as callers see it, or null for one whose target this version cannot read: a kind
 * a newer version stored during a rolling deploy. Lists leave such a request out rather than fail.
 */
function projectAccessRequest(
  row: AccessRequestPresentation,
  requester: AccessRequestRecord['requester']
): AccessRequestRecord | null {
  const target = storedAccessRequestTargetSchema.safeParse(row.target)
  if (!target.success) {
    logger.warn('Skipped an access request with an unreadable target', { requestId: row.id })
    return null
  }
  return {
    id: row.id,
    organizationId: row.organizationId,
    workspaceId: row.workspaceId,
    target: target.data,
    targetLabel: row.targetLabel,
    reason: row.reason,
    status: row.status,
    decisionReason: row.decisionReason,
    createdAt: row.createdAt.toISOString(),
    decidedAt: row.decidedAt?.toISOString() ?? null,
    groupName: row.groupName,
    requester,
    filedBy: projectParty(row.filedByKind, row.filedByUserId, row.filedByApiKeyId, row.filedByName),
    decidedBy: projectParty(
      row.decidedByKind,
      row.decidedBy,
      row.decidedByApiKeyId,
      row.decidedByName
    ),
    context:
      row.requestContext === null
        ? null
        : storedAccessRequestContextSchema.parse(row.requestContext),
  }
}

function presentable(
  rows: { row: AccessRequestPresentation; requester: AccessRequestRecord['requester'] }[]
): AccessRequestRecord[] {
  return rows.flatMap(({ row, requester }) => projectAccessRequest(row, requester) ?? [])
}

export async function listAccessRequestRecords(
  executor: DbOrTx,
  where: SQL,
  limit: number,
  offset: number,
  search?: string,
  paging?: AccessRequestPaging
): Promise<AccessRequestList> {
  const searchTerm = search?.trim()
  const pattern = searchTerm ? `%${escapeLikePattern(searchTerm)}%` : undefined
  const filteredWhere = and(
    where,
    pattern
      ? or(
          ilike(permissionAccessRequest.targetLabel, pattern),
          ilike(user.name, pattern),
          ilike(user.email, pattern)
        )
      : undefined
  )
  type PageRow = { row: AccessRequestPresentation; requester: AccessRequestRecord['requester'] }
  const keys = [
    paging?.sortBy === 'targetLabel'
      ? textKey<PageRow>(permissionAccessRequest.targetLabel, ({ row }) => row.targetLabel)
      : timestampKey<PageRow>(permissionAccessRequest.createdAt, ({ row }) => row.createdAt),
    textKey<PageRow>(permissionAccessRequest.id, ({ row }) => row.id),
  ]
  const rows = await executor
    .select({
      row: {
        id: permissionAccessRequest.id,
        organizationId: permissionAccessRequest.organizationId,
        workspaceId: permissionAccessRequest.workspaceId,
        target: permissionAccessRequest.target,
        targetLabel: permissionAccessRequest.targetLabel,
        reason: permissionAccessRequest.reason,
        status: permissionAccessRequest.status,
        decisionReason: permissionAccessRequest.decisionReason,
        createdAt: permissionAccessRequest.createdAt,
        decidedAt: permissionAccessRequest.decidedAt,
        groupName: permissionAccessRequest.groupName,
        filedByKind: permissionAccessRequest.filedByKind,
        filedByUserId: permissionAccessRequest.filedByUserId,
        filedByApiKeyId: permissionAccessRequest.filedByApiKeyId,
        filedByName: permissionAccessRequest.filedByName,
        decidedByKind: permissionAccessRequest.decidedByKind,
        decidedBy: permissionAccessRequest.decidedBy,
        decidedByApiKeyId: permissionAccessRequest.decidedByApiKeyId,
        decidedByName: permissionAccessRequest.decidedByName,
        requestContext: permissionAccessRequest.requestContext,
      },
      requester: { id: user.id, name: user.name, email: user.email },
    })
    .from(permissionAccessRequest)
    .innerJoin(user, eq(user.id, permissionAccessRequest.requesterId))
    .where(
      and(
        filteredWhere,
        paging ? resumeKeyset(keys, paging.cursorKeys, paging.sortOrder) : undefined
      )
    )
    .orderBy(
      ...(paging
        ? listOrderBy(keysetColumns(keys), paging.sortOrder)
        : [desc(permissionAccessRequest.createdAt), desc(permissionAccessRequest.id)])
    )
    .limit(paging ? limit + 1 : limit)
    .offset(paging ? 0 : offset)
  const [aggregate] = await executor
    .select({ total: count() })
    .from(permissionAccessRequest)
    .innerJoin(user, eq(user.id, permissionAccessRequest.requesterId))
    .where(filteredWhere)
  const total = aggregate?.total ?? 0
  if (paging) {
    const page = keysetPage(keys, rows, limit)
    return {
      requests: presentable(page.data),
      nextCursorKeys: page.nextCursorKeys,
      hasMore: page.nextCursorKeys !== null,
      total,
    }
  }
  return {
    requests: presentable(rows),
    total,
    hasMore: offset + rows.length < total,
  }
}
