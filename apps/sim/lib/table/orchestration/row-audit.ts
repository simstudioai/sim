import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { type Principal, resolvePrincipalAuditAttribution } from '@sim/auth/principal'
import type { TableDefinition } from '@/lib/table/types'

/** A row write, in the shape the row use cases record. Counts and a row id, never cell values. */
interface TableRowChange {
  op: string
  rowId?: string
  rowsInserted?: number
  rowsUpdated?: number
  rowsDeleted?: number
}

/**
 * Records rows changed by a surface that writes through the row service directly (the v1 API), so
 * it has no use case to record the change for it. Attributed to the key: a workspace key is no
 * person.
 */
export function recordTableRowChange(
  principal: Principal,
  table: Pick<TableDefinition, 'id' | 'name' | 'workspaceId'>,
  change: TableRowChange
): void {
  const { rowsInserted = 0, rowsUpdated = 0, rowsDeleted = 0 } = change
  const changes = [
    rowsInserted ? `Inserted ${rowsInserted}` : undefined,
    rowsUpdated ? `Updated ${rowsUpdated}` : undefined,
    rowsDeleted ? `Deleted ${rowsDeleted}` : undefined,
  ].filter((text) => text !== undefined)
  if (changes.length === 0) return

  const { actor, actorId, actorName } = resolvePrincipalAuditAttribution(principal)
  recordAudit({
    workspaceId: table.workspaceId,
    actorId,
    actorName,
    action: AuditAction.TABLE_UPDATED,
    resourceType: AuditResourceType.TABLE,
    resourceId: table.id,
    resourceName: table.name,
    description: `${changes.join(', ')} row(s) in table "${table.name}"`,
    metadata: { ...change, actor },
  })
}
