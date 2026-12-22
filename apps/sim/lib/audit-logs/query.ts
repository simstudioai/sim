import { dbReplica } from '@sim/db'
import { auditLog } from '@sim/db/schema'
import { escapeLikePattern } from '@sim/utils/string'
import type { InferSelectModel } from 'drizzle-orm'
import { and, desc, eq, gte, ilike, inArray, isNull, lte, or, type SQL, sql } from 'drizzle-orm'
import { parseUnorderedList } from '@/lib/api/cursor-binding'

type DbAuditLog = InferSelectModel<typeof auditLog>

interface CursorData {
  createdAt: string
  id: string
}

function encodeCursor(data: CursorData): string {
  return Buffer.from(JSON.stringify(data)).toString('base64')
}

export function decodeAuditLogCursor(cursor: string): CursorData | null {
  try {
    const decoded: unknown = JSON.parse(Buffer.from(cursor, 'base64').toString())
    if (!decoded || typeof decoded !== 'object' || Array.isArray(decoded)) return null
    const { createdAt, id } = decoded as Partial<CursorData>
    if (
      typeof createdAt !== 'string' ||
      Number.isNaN(new Date(createdAt).getTime()) ||
      typeof id !== 'string' ||
      !id
    ) {
      return null
    }
    return { createdAt, id }
  } catch {
    return null
  }
}

export interface AuditLogFilterParams {
  action?: string
  resourceType?: string
  resourceId?: string
  workspaceId?: string
  actorId?: string
  actorEmail?: string
  search?: string
  startDate?: string
  endDate?: string
}

/**
 * Compiles the caller-supplied filters into SQL conditions.
 *
 * `resourceType` is a comma-separated set, parsed through
 * {@link parseUnorderedList} — the same parse the v2 cursor scope fingerprints
 * through. Splitting it here independently is what let `file,workflow` and
 * `file, workflow` mean one thing to the query and another to the cursor.
 */
export function buildFilterConditions(params: AuditLogFilterParams): SQL<unknown>[] {
  const conditions: SQL<unknown>[] = []

  if (params.action) conditions.push(eq(auditLog.action, params.action))
  if (params.resourceType) {
    const types = parseUnorderedList(params.resourceType) ?? []
    if (types.length === 1) conditions.push(eq(auditLog.resourceType, types[0]))
    else if (types.length > 1) conditions.push(inArray(auditLog.resourceType, types))
  }
  if (params.resourceId) conditions.push(eq(auditLog.resourceId, params.resourceId))
  if (params.workspaceId) conditions.push(eq(auditLog.workspaceId, params.workspaceId))
  if (params.actorId) conditions.push(eq(auditLog.actorId, params.actorId))
  if (params.actorEmail) conditions.push(eq(auditLog.actorEmail, params.actorEmail))

  if (params.search) {
    const searchTerm = `%${escapeLikePattern(params.search)}%`
    conditions.push(
      or(
        ilike(auditLog.action, searchTerm),
        ilike(auditLog.actorEmail, searchTerm),
        ilike(auditLog.actorName, searchTerm),
        ilike(auditLog.resourceName, searchTerm),
        ilike(auditLog.description, searchTerm)
      )!
    )
  }

  if (params.startDate) conditions.push(gte(auditLog.createdAt, new Date(params.startDate)))
  if (params.endDate) conditions.push(lte(auditLog.createdAt, new Date(params.endDate)))

  return conditions
}

export interface AuditLogScope {
  organizationId: string
  orgMemberIds: string[]
  /** Whether to include entries whose actor is not a current member of the organization. */
  includeDeparted: boolean
}

/** The tenant boundary: entries stored with the organization, by its members unless departed count. */
function scopeConditions({ organizationId, orgMemberIds, includeDeparted }: AuditLogScope) {
  return [
    eq(auditLog.organizationId, organizationId),
    includeDeparted
      ? undefined
      : or(isNull(auditLog.actorId), inArray(auditLog.actorId, orgMemberIds)),
  ]
}

const auditLogTimestamp = sql`date_trunc('milliseconds', ${auditLog.createdAt})`
const auditLogOrder = [desc(auditLogTimestamp), desc(auditLog.id)]

/** One row comparison, so the listing's index seeks straight to the cursor. */
function cursorCondition(cursorData: CursorData): SQL<unknown> {
  const cursorDate = sql.param(new Date(cursorData.createdAt), auditLog.createdAt)
  return sql`(${auditLogTimestamp}, ${auditLog.id}) < (${cursorDate}::timestamp, ${cursorData.id})`
}

/**
 * The time range as bounds on the listing's sort key, so its index scan starts and stops at the
 * range. They only narrow the scan: a `Date` holds whole milliseconds and `date_trunc` never
 * decreases, so every row {@link buildFilterConditions} keeps is inside them.
 */
function timeRangeKeyBounds({ startDate, endDate }: AuditLogFilterParams): SQL<unknown>[] {
  const bound = (date: string) => sql`${sql.param(new Date(date), auditLog.createdAt)}::timestamp`
  const bounds: SQL<unknown>[] = []
  if (startDate) bounds.push(sql`${auditLogTimestamp} >= ${bound(startDate)}`)
  if (endDate) bounds.push(sql`${auditLogTimestamp} <= ${bound(endDate)}`)
  return bounds
}

interface CursorPaginatedResult {
  data: DbAuditLog[]
  nextCursor?: string
  truncated?: boolean
}

/**
 * One page of the organization's audit log matching `filters`, newest first. An optional byte
 * budget bounds each database page before hydration and stops at oversized rows.
 */
export async function queryAuditLogs(
  scope: AuditLogScope,
  filters: AuditLogFilterParams,
  limit: number,
  cursor?: string,
  maxBytes?: number
): Promise<CursorPaginatedResult> {
  const cursorData = cursor ? decodeAuditLogCursor(cursor) : null
  const condition = and(
    ...scopeConditions(scope),
    ...buildFilterConditions(filters),
    ...timeRangeKeyBounds(filters),
    cursorData ? cursorCondition(cursorData) : undefined
  )
  if (maxBytes !== undefined) {
    return dbReplica.transaction(
      async (tx) => {
        const candidates = await tx
          .select({
            id: auditLog.id,
            bytes: sql<number>`octet_length(row_to_json(${auditLog})::text)`.mapWith(Number),
          })
          .from(auditLog)
          .where(condition)
          .orderBy(...auditLogOrder)
          .limit(limit + 1)
        const ids: string[] = []
        let bytes = 0
        let truncated = false
        for (const candidate of candidates.slice(0, limit)) {
          if (candidate.bytes > maxBytes) {
            truncated = true
            break
          }
          if (bytes + candidate.bytes > maxBytes) break
          ids.push(candidate.id)
          bytes += candidate.bytes
        }
        const data =
          ids.length > 0
            ? await tx
                .select()
                .from(auditLog)
                .where(inArray(auditLog.id, ids))
                .orderBy(...auditLogOrder)
                .limit(limit)
            : []
        const last = data.at(-1)
        return {
          data,
          truncated,
          nextCursor:
            candidates.length > data.length && last
              ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
              : undefined,
        }
      },
      { isolationLevel: 'repeatable read', accessMode: 'read only' }
    )
  }

  const rows = await dbReplica
    .select()
    .from(auditLog)
    .where(condition)
    .orderBy(...auditLogOrder)
    .limit(limit + 1)

  const hasMore = rows.length > limit
  const data = rows.slice(0, limit)
  const last = data.at(-1)
  return {
    data,
    nextCursor:
      hasMore && last
        ? encodeCursor({ createdAt: last.createdAt.toISOString(), id: last.id })
        : undefined,
  }
}
