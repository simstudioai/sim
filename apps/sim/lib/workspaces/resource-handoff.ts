import {
  chat,
  credential,
  folder,
  knowledgeBase,
  member,
  permissions,
  user,
  userTableDefinitions,
  workflow,
  workflowMcpServer,
  workspace,
  workspaceEnvironment,
  workspaceFile,
  workspaceFiles,
} from '@sim/db/schema'
import { ORG_ADMIN_ROLES } from '@sim/platform-authz/workspace'
import { and, asc, type Column, eq, inArray, isNull, or, type SQL, sql } from 'drizzle-orm'
import { textArrayLiteral } from '@/lib/db/arrays'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  handoffProjectsForWorkspaceDepartureTx,
  lockProjectsForResourceDepartureTx,
} from '@/lib/projects/resource-handoff'
import { handoffFileCreatorsInTx } from '@/lib/uploads/contexts/workspace/creator-handoff'
import { WORKSPACE_SHARED_FILE_CONTEXTS } from '@/lib/uploads/shared/types'
import {
  findWorkspaceBillingReplacement,
  reassignWorkflowOwnershipForWorkspaceMemberRemovalTx,
} from '@/lib/workspaces/utils'

/**
 * Workspace credentials the workspace shares rather than a person holds: its secrets and its
 * service accounts. A workspace OAuth credential is its account's tokens, which go with that
 * account. `created_by` is these rows' author, never their access, so handing it to a successor
 * keeps them from cascading with their creator.
 *
 * A secret name reserved with no value yet stays with its reserver: while it is empty,
 * `created_by` tells the first saver's hand-over (`giveReservedWorkspaceEnvCredentialsToSaver`)
 * whether the saver chose the record's admins. Moved to a successor, their first save would keep
 * the admins and visibility the reserver set up. With no value, it has nothing to lose.
 */
const SHARED_WORKSPACE_CREDENTIAL = or(
  eq(credential.type, 'service_account'),
  and(
    eq(credential.type, 'env_workspace'),
    sql`EXISTS (SELECT 1 FROM ${workspaceEnvironment} AS stored
      WHERE stored.workspace_id = ${credential}.workspace_id
        AND stored.variables -> ${credential}.env_key IS NOT NULL)`
  )
)

/**
 * Finds surviving containers from ownership references, including departures predating handoff.
 * `workspaceIds` limits the scan to those workspaces. A departure passes the ones it leaves: an
 * unscoped scan reads every row the user ever created, under the departure's Project lock.
 */
export async function listSharedResourceWorkspaceIdsForUser(
  executor: DbOrTx,
  userId: string,
  workspaceIds?: readonly string[]
) {
  if (workspaceIds?.length === 0) return []
  const within = (column: Column): SQL =>
    workspaceIds ? sql` AND ${column} = ANY(${textArrayLiteral(workspaceIds)})` : sql``
  const rows = await executor.execute<{ workspaceId: string }>(sql`
    SELECT DISTINCT "workspaceId" FROM (
      SELECT ${workflow.workspaceId} AS "workspaceId" FROM ${workflow} WHERE ${workflow.userId} = ${userId}${within(workflow.workspaceId)}
      UNION ALL SELECT ${folder.workspaceId} FROM ${folder} WHERE ${folder.userId} = ${userId}${within(folder.workspaceId)}
      UNION ALL SELECT ${userTableDefinitions.workspaceId} FROM ${userTableDefinitions} WHERE ${userTableDefinitions.createdBy} = ${userId}${within(userTableDefinitions.workspaceId)}
      UNION ALL SELECT ${knowledgeBase.workspaceId} FROM ${knowledgeBase} WHERE ${knowledgeBase.userId} = ${userId}${within(knowledgeBase.workspaceId)}
      UNION ALL SELECT ${workspaceFiles.workspaceId} FROM ${workspaceFiles}
        WHERE ${workspaceFiles.userId} = ${userId} AND ${inArray(workspaceFiles.context, WORKSPACE_SHARED_FILE_CONTEXTS)} AND ${workspaceFiles.chatId} IS NULL${within(workspaceFiles.workspaceId)}
      UNION ALL SELECT ${workspaceFile.workspaceId} FROM ${workspaceFile} WHERE ${workspaceFile.uploadedBy} = ${userId}${within(workspaceFile.workspaceId)}
      UNION ALL SELECT ${workflowMcpServer.workspaceId} FROM ${workflowMcpServer}
        WHERE ${workflowMcpServer.createdBy} = ${userId} AND NOT ${workflowMcpServer.isPublic}${within(workflowMcpServer.workspaceId)}
      UNION ALL SELECT ${workflow.workspaceId} FROM ${chat} JOIN ${workflow} ON ${workflow.id} = ${chat.workflowId} WHERE ${chat.userId} = ${userId}${within(workflow.workspaceId)}
      UNION ALL SELECT ${credential.workspaceId} FROM ${credential}
        WHERE ${credential.createdBy} = ${userId} AND ${SHARED_WORKSPACE_CREDENTIAL}${within(credential.workspaceId)}
    ) owned WHERE "workspaceId" IS NOT NULL
    ORDER BY "workspaceId"
  `)
  return rows.map((row) => row.workspaceId)
}

/** Holds a real successor and their current grant through the handoff transaction. */
async function hasWorkspaceSuccessor(
  tx: DbOrTx,
  row: { id: string; organizationId: string | null; billedAccountUserId: string },
  departingUserId: string,
  hold: boolean
): Promise<boolean> {
  const successor = row.billedAccountUserId
  if (!successor || successor === departingUserId) return false
  const accountQuery = tx.select({ id: user.id }).from(user).where(eq(user.id, successor))
  const [account] = await (hold ? accountQuery.for('key share') : accountQuery)
  if (!account) return false
  const grantQuery = tx
    .select({ id: permissions.id })
    .from(permissions)
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, row.id),
        eq(permissions.userId, successor)
      )
    )
  const [grant] = await (hold ? grantQuery.for('share') : grantQuery)
  if (grant) return true
  if (!row.organizationId) return false
  const membershipQuery = tx
    .select({ id: member.id })
    .from(member)
    .where(
      and(
        eq(member.organizationId, row.organizationId),
        eq(member.userId, successor),
        inArray(member.role, ORG_ADMIN_ROLES)
      )
    )
  const [membership] = await (hold ? membershipQuery.for('share') : membershipQuery)
  return Boolean(membership)
}

/** Read-only feasibility check, including the billing replacement applied before resource handoff. */
export async function listUnresolvedSharedResourceWorkspaces(
  executor: DbOrTx,
  departingUserId: string,
  doomedWorkspaceIds: string[]
): Promise<string[]> {
  const doomed = new Set(doomedWorkspaceIds)
  const ids = (await listSharedResourceWorkspaceIdsForUser(executor, departingUserId)).filter(
    (id) => !doomed.has(id)
  )
  if (!ids.length) return []
  const rows = await executor
    .select({
      id: workspace.id,
      ownerId: workspace.ownerId,
      organizationId: workspace.organizationId,
      billedAccountUserId: workspace.billedAccountUserId,
    })
    .from(workspace)
    .where(inArray(workspace.id, ids))
  const unresolved: string[] = []
  for (const row of rows) {
    const successor =
      row.billedAccountUserId === departingUserId
        ? await findWorkspaceBillingReplacement(executor, row, departingUserId)
        : row.billedAccountUserId
    if (
      !successor ||
      !(await hasWorkspaceSuccessor(
        executor,
        { ...row, billedAccountUserId: successor },
        departingUserId,
        false
      ))
    ) {
      unresolved.push(row.id)
    }
  }
  return unresolved
}

/**
 * Moves shared lifecycle references before access is revoked. No active-row filter: archived
 * resources and their children must survive the eventual user cascade too. Successor validation
 * finishes before any write, so a refusal cannot leave a partially transferred batch.
 */
export async function reassignSharedResourceOwnershipForWorkspaceMemberRemovalTx({
  tx,
  workspaceIds,
  departingUserId,
}: {
  tx: DbTransaction
  workspaceIds: string[]
  departingUserId: string
}): Promise<{ unresolved: string[] }> {
  const ids = [...new Set(workspaceIds)].sort()
  if (!ids.length) return { unresolved: [] }
  await lockProjectsForResourceDepartureTx(tx, ids)
  const rows = await tx
    .select({
      id: workspace.id,
      ownerId: workspace.ownerId,
      organizationId: workspace.organizationId,
      billedAccountUserId: workspace.billedAccountUserId,
    })
    .from(workspace)
    .where(inArray(workspace.id, ids))
    .orderBy(asc(workspace.id))
    .for('no key update')

  const owned = new Set(await listSharedResourceWorkspaceIdsForUser(tx, departingUserId, ids))
  const unresolved: string[] = []
  for (const row of rows) {
    if (
      (owned.has(row.id) || row.ownerId === departingUserId) &&
      !(await hasWorkspaceSuccessor(tx, row, departingUserId, true))
    )
      unresolved.push(row.id)
  }
  if (unresolved.length) return { unresolved }
  await handoffProjectsForWorkspaceDepartureTx(tx, departingUserId, ids)

  for (const row of rows) {
    if (!owned.has(row.id)) continue
    const userId = row.billedAccountUserId
    const updatedAt = new Date()
    await reassignWorkflowOwnershipForWorkspaceMemberRemovalTx({
      tx,
      workspaceIds: [row.id],
      departingUserId,
    })
    await tx
      .update(folder)
      .set({ userId, updatedAt })
      .where(and(eq(folder.workspaceId, row.id), eq(folder.userId, departingUserId)))
    await tx
      .update(userTableDefinitions)
      .set({ createdBy: userId, updatedAt })
      .where(
        and(
          eq(userTableDefinitions.workspaceId, row.id),
          eq(userTableDefinitions.createdBy, departingUserId)
        )
      )
    await tx
      .update(knowledgeBase)
      .set({ userId, updatedAt })
      .where(and(eq(knowledgeBase.workspaceId, row.id), eq(knowledgeBase.userId, departingUserId)))
    await handoffFileCreatorsInTx(
      tx,
      and(
        eq(workspaceFiles.workspaceId, row.id),
        eq(workspaceFiles.userId, departingUserId),
        inArray(workspaceFiles.context, WORKSPACE_SHARED_FILE_CONTEXTS),
        isNull(workspaceFiles.chatId)
      ),
      userId
    )
    await tx
      .update(workspaceFile)
      .set({ uploadedBy: userId })
      .where(
        and(eq(workspaceFile.workspaceId, row.id), eq(workspaceFile.uploadedBy, departingUserId))
      )
    await tx
      .update(chat)
      .set({ userId, updatedAt })
      .where(
        and(
          eq(chat.userId, departingUserId),
          inArray(
            chat.workflowId,
            tx.select({ id: workflow.id }).from(workflow).where(eq(workflow.workspaceId, row.id))
          )
        )
      )
    await tx
      .update(workflowMcpServer)
      .set({ createdBy: userId, updatedAt })
      .where(
        and(
          eq(workflowMcpServer.workspaceId, row.id),
          eq(workflowMcpServer.createdBy, departingUserId),
          eq(workflowMcpServer.isPublic, false)
        )
      )
    await tx
      .update(credential)
      .set({ createdBy: userId, updatedAt })
      .where(
        and(
          eq(credential.workspaceId, row.id),
          eq(credential.createdBy, departingUserId),
          SHARED_WORKSPACE_CREDENTIAL
        )
      )
  }
  return { unresolved: [] }
}
