import { auditLog } from '@sim/db/schema'
import { toStringOrNull } from '@sim/utils/coerce'
import { isRecordLike } from '@sim/utils/object'
import { and, inArray } from 'drizzle-orm'
import { auditOutcome } from '@/ee/audit-logs/lib/outcome'
import { buildOrgScopeCondition } from '@/ee/audit-logs/lib/query'
import { DATA_DRAIN_LIMITS } from '@/ee/data-drains/lib/limits'
import {
  decodeTimeCursor,
  encodeTimeCursor,
  timeCursorOrderBy,
  timeCursorPredicate,
  timeCursorStabilityBound,
} from '@/ee/data-drains/lib/sources/cursor'
import { readBoundedSourcePage } from '@/ee/data-drains/lib/sources/helpers'
import type { Cursor, DrainRow, DrainSource, SourcePageInput } from '@/ee/data-drains/lib/types'

/** An entry, with the organization whose drain exports it. */
type AuditLogRow = typeof auditLog.$inferSelect & DrainRow & { organizationId: string }

/**
 * Drains audit events scoped to the organization: rows from any of the org's
 * workspaces, plus organization-level rows using the same tenant predicate as
 * the audit viewer. Departed actors remain part of the exported security trail.
 */
async function* pages(input: SourcePageInput): AsyncIterable<AuditLogRow[]> {
  const scopeClause = buildOrgScopeCondition({
    organizationId: input.organizationId,
    orgMemberIds: [],
    includeDeparted: true,
  })

  let cursor = decodeTimeCursor(input.cursor)
  while (!input.signal.aborted) {
    const cursorClause = timeCursorPredicate(auditLog.createdAt, auditLog.id, cursor)

    const orderBy = timeCursorOrderBy(auditLog.createdAt, auditLog.id)
    const rows = await readBoundedSourcePage({
      table: auditLog,
      idColumn: auditLog.id,
      condition: and(scopeClause, timeCursorStabilityBound(auditLog.createdAt), cursorClause),
      orderBy,
      chunkSize: input.chunkSize,
      read: (tx, ids) =>
        tx
          .select()
          .from(auditLog)
          .where(inArray(auditLog.id, ids))
          .orderBy(...orderBy),
    })

    if (rows.length === 0) return
    yield rows.map((row) => ({ ...row, organizationId: input.organizationId }))
    const last = rows[rows.length - 1]
    cursor = { ts: last.createdAt.toISOString(), id: last.id }
    if (rows.length < Math.min(input.chunkSize, DATA_DRAIN_LIMITS.pageRows)) return
  }
}

export const auditLogsSource: DrainSource<AuditLogRow> = {
  type: 'audit_logs',
  displayName: 'Audit logs',
  pages,
  serialize(row) {
    const context =
      isRecordLike(row.metadata) && isRecordLike(row.metadata.context) ? row.metadata.context : {}
    return {
      id: row.id,
      organizationId: row.organizationId,
      workspaceId: row.workspaceId,
      actorId: row.actorId,
      actorName: row.actorName,
      actorEmail: row.actorEmail,
      action: row.action,
      outcome: auditOutcome(row),
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      resourceName: row.resourceName,
      description: row.description,
      metadata: row.metadata,
      ipAddress: row.ipAddress,
      userAgent: row.userAgent,
      surface: row.surface,
      impersonatedBy: toStringOrNull(context.impersonatedBy),
      requestId: toStringOrNull(context.requestId),
      createdAt: row.createdAt.toISOString(),
    }
  },
  cursorAfter(row): Cursor {
    return encodeTimeCursor({ ts: row.createdAt.toISOString(), id: row.id })
  },
}
