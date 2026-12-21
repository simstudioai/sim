import { AuditAction, AuditResourceType, recordAudit } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { toError } from '@sim/utils/errors'
import {
  OrchestrationError,
  type OrchestrationErrorCode,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import { generateRequestId } from '@/lib/core/utils/request'
import { captureServerEvent } from '@/lib/posthog/server'
import { TableLockedError } from '@/lib/table/mutation-locks'
import { deleteRow } from '@/lib/table/rows/service'
import { deleteTable } from '@/lib/table/service'
import type { TableDefinition, TableLockKind } from '@/lib/table/types'

const logger = createLogger('TableOrchestration')

export interface PerformDeleteTableParams {
  table: TableDefinition
  userId: string
  requestId?: string
  /** Forwarded to the audit record for IP / user-agent capture. */
  request?: OrchestrationRequestContext
}

export interface PerformDeleteTableResult {
  success: boolean
  error?: string
  errorCode?: OrchestrationErrorCode
  /** Which lock rejected the write. Set only when `errorCode` is `'locked'`. */
  lock?: TableLockKind
}

/**
 * Archives a table on behalf of `userId`.
 *
 * The audit lives here rather than in `deleteTable` so that auditing follows
 * from "a user performed this operation", not from which function a caller
 * reached for. The rollback and cleanup paths call the service directly and
 * are silent by construction, and a repeat delete of an already-archived table
 * logs nothing because the service reports that it archived no row.
 */
export async function performDeleteTable(
  params: PerformDeleteTableParams
): Promise<PerformDeleteTableResult> {
  const { table, userId, request } = params
  const requestId = params.requestId ?? generateRequestId()

  let archived: { name: string; workspaceId: string | null } | null
  try {
    ;({ archived } = await deleteTable(table.id, requestId))
  } catch (error) {
    if (error instanceof TableLockedError) {
      return { success: false, error: error.message, errorCode: 'locked', lock: error.lock }
    }
    if (error instanceof OrchestrationError) {
      return { success: false, error: error.message, errorCode: error.code }
    }
    logger.error(`Failed to delete table ${table.id}`, { requestId, error })
    return { success: false, error: toError(error).message, errorCode: 'internal' }
  }

  // Both the audit and the analytics event describe an archive that happened, so
  // both hang off the same evidence that one did. A repeat delete of an
  // already-archived table succeeds and records nothing.
  if (archived) {
    recordAudit({
      workspaceId: archived.workspaceId,
      actorId: userId,
      action: AuditAction.TABLE_DELETED,
      resourceType: AuditResourceType.TABLE,
      resourceId: table.id,
      resourceName: archived.name,
      description: `Archived table "${archived.name}"`,
      ...(request ? { request } : {}),
    })
    captureServerEvent(
      userId,
      'table_deleted',
      { table_id: table.id, workspace_id: table.workspaceId },
      { groups: { workspace: table.workspaceId } }
    )
  }

  return { success: true }
}

export interface PerformDeleteTableRowParams {
  table: TableDefinition
  rowId: string
  requestId?: string
}

export interface PerformDeleteTableRowResult {
  success: boolean
  error?: string
  errorCode?: OrchestrationErrorCode
  /** Which lock rejected the write. Set only when `errorCode` is `'locked'`. */
  lock?: TableLockKind
}

/**
 * Deletes a single row through the row service, so the delete lock is enforced
 * and the row-count and ordering bookkeeping runs. A raw `db.delete` skips both
 * and returns success on a locked table.
 */
export async function performDeleteTableRow(
  params: PerformDeleteTableRowParams
): Promise<PerformDeleteTableRowResult> {
  const { table, rowId } = params
  const requestId = params.requestId ?? generateRequestId()

  try {
    await deleteRow(table, rowId, requestId)
    return { success: true }
  } catch (error) {
    if (error instanceof TableLockedError) {
      return { success: false, error: error.message, errorCode: 'locked', lock: error.lock }
    }
    if (error instanceof OrchestrationError) {
      return { success: false, error: error.message, errorCode: error.code }
    }
    logger.error(`Failed to delete row ${rowId} from table ${table.id}`, { requestId, error })
    return { success: false, error: toError(error).message, errorCode: 'internal' }
  }
}
