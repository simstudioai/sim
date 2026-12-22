import { db } from '@sim/db'
import { member, workflow, workspace } from '@sim/db/schema'
import { and, eq, isNotNull, isNull, type SQL, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import { ADMISSION_REJECTION_CODE } from '@/lib/core/admission/rejection'
import type { DbOrTx } from '@/lib/db/types'

/**
 * Days a retired workspace is kept before the daily sweep archives it. A retired workspace runs
 * nothing and is read-only (see `workspace.retiredAt`): triggers are not switched off when it
 * retires, every claim, delivery and run checks it instead, so restoring the workspace brings
 * each one back exactly as it was.
 */
export const RETIRED_WORKSPACE_RETENTION_DAYS = 90

/** {@link RETIRED_WORKSPACE_RETENTION_DAYS} in milliseconds. */
export const RETIRED_WORKSPACE_RETENTION_MS = RETIRED_WORKSPACE_RETENTION_DAYS * 24 * 60 * 60 * 1000

/** When the daily sweep deletes a workspace retired at `retiredAt`. */
export function retiredWorkspaceDeletesAt(retiredAt: Date): Date {
  return new Date(retiredAt.getTime() + RETIRED_WORKSPACE_RETENTION_MS)
}

/**
 * A `workspace` row whose member is in the organization, so it is kept however long it has been
 * retired: a Search-only member gets it back with Platform access, and one who has Platform access
 * again gets it back once their queued restore runs.
 */
export const keptForMember = sql<boolean>`EXISTS (SELECT 1 FROM ${member} AS present_member WHERE present_member.user_id = ${workspace}.member_user_id AND present_member.organization_id = ${workspace}.organization_id)`

/** Refusal code for work in a retired workspace; never counts toward a trigger's auto-disable. */
export const WORKSPACE_RETIRED_CODE = ADMISSION_REJECTION_CODE.WORKSPACE_RETIRED

export const WORKSPACE_RETIRED_MESSAGE =
  'This workspace is retired because its member left the organization or became Search-only. An organization admin can transfer or delete it.'

/**
 * Rows whose workspace (named by `workspaceIdColumn`) is not retired. Correlated on the workspace
 * primary key, so it adds no join to the selection it guards; a null workspace id passes. This and
 * the check below alias the tables they read, so they stay unambiguous when the guarded query also
 * selects from `workflow` or `workspace`, and are plain SQL so they hold no connection.
 */
export function workspaceNotRetired(workspaceIdColumn: AnyPgColumn | SQL): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM ${workspace} AS retired_workspace WHERE retired_workspace.id = ${workspaceIdColumn} AND retired_workspace.retired_at IS NOT NULL AND retired_workspace.archived_at IS NULL)`
}

/** Rows whose workflow (named by `workflowIdColumn`) is not in a retired workspace. */
export function workflowWorkspaceNotRetired(workflowIdColumn: AnyPgColumn | SQL): SQL {
  return sql`NOT EXISTS (SELECT 1 FROM ${workflow} AS retired_workflow INNER JOIN ${workspace} AS retired_workspace ON retired_workspace.id = retired_workflow.workspace_id WHERE retired_workflow.id = ${workflowIdColumn} AND retired_workspace.retired_at IS NOT NULL AND retired_workspace.archived_at IS NULL)`
}

/**
 * Whether the workspace is retired. Archiving ends a retirement: an archived workspace is handled
 * as archived from then on. A workspace that does not exist is not retired.
 */
export async function isWorkspaceRetired(
  workspaceId: string,
  executor: Pick<DbOrTx, 'select'> = db
): Promise<boolean> {
  const [row] = await executor
    .select({ retiredAt: workspace.retiredAt, archivedAt: workspace.archivedAt })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  return Boolean(row?.retiredAt && !row.archivedAt)
}

/**
 * Whether the workspace is retired, and which workspace the workflow is in, read in one statement so
 * both are as of one moment. Run admission reads the workflow before this: a move out of the
 * retired workspace that commits in between, then a restore or deletion of it, would otherwise
 * pass a run for a workflow that is no longer there. `workflowWorkspaceId` is undefined when either
 * row is gone.
 */
export async function readWorkspaceRetirementForWorkflow(
  workspaceId: string,
  workflowId: string
): Promise<{ retired: boolean; workflowWorkspaceId: string | null | undefined }> {
  const [row] = await db
    .select({
      retiredAt: workspace.retiredAt,
      archivedAt: workspace.archivedAt,
      workflowId: workflow.id,
      workflowWorkspaceId: workflow.workspaceId,
    })
    .from(workspace)
    .leftJoin(workflow, eq(workflow.id, workflowId))
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  return {
    retired: Boolean(row?.retiredAt && !row.archivedAt),
    workflowWorkspaceId: row?.workflowId ? row.workflowWorkspaceId : undefined,
  }
}

/** Whether this person has a retired member workspace in the organization waiting for them. */
export async function hasRetiredMemberWorkspace(
  executor: Pick<DbOrTx, 'select'>,
  organizationId: string,
  userId: string
): Promise<boolean> {
  const [row] = await executor
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.memberUserId, userId),
        isNotNull(workspace.retiredAt),
        isNull(workspace.archivedAt)
      )
    )
    .limit(1)
  return Boolean(row)
}
