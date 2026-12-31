import { db } from '@sim/db'
import { member, permissions, user, workflow, workspace as workspaceTable } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import type { PermissionType } from '@sim/platform-authz/workspace'
import { isOrgAdminRole, ORG_ADMIN_ROLES } from '@sim/platform-authz/workspace'
import { generateId } from '@sim/utils/id'
import {
  and,
  asc,
  count,
  desc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  ne,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { searchFilter } from '@/lib/api/list-query'
import {
  changeWorkspaceStoragePayerInTx,
  type ChangeWorkspaceStoragePayerParams,
} from '@/lib/billing/storage/payer-transfer'
import type { DbClient, DbOrTx } from '@/lib/db/types'
import { workspaceOrMemberSearch } from '@/lib/organizations/queries'
import { listedForOrganizationAdmin } from '@/lib/workspaces/member-workspaces/scope'

const logger = createLogger('WorkspaceUtils')

export interface WorkspaceBillingSettings {
  billedAccountUserId: string | null
  allowPersonalApiKeys: boolean
}

export type WorkspaceScope = 'active' | 'archived' | 'all'

export async function getWorkspaceBillingSettings(
  workspaceId: string,
  executor: DbClient = db
): Promise<WorkspaceBillingSettings | null> {
  if (!workspaceId) {
    return null
  }

  const rows = await executor
    .select({
      billedAccountUserId: workspaceTable.billedAccountUserId,
      allowPersonalApiKeys: workspaceTable.allowPersonalApiKeys,
    })
    .from(workspaceTable)
    .where(and(eq(workspaceTable.id, workspaceId), isNull(workspaceTable.archivedAt)))
    .limit(1)

  if (!rows.length) {
    return null
  }

  return {
    billedAccountUserId: rows[0].billedAccountUserId ?? null,
    allowPersonalApiKeys: rows[0].allowPersonalApiKeys ?? false,
  }
}

export async function getWorkspaceBilledAccountUserId(workspaceId: string): Promise<string | null> {
  const settings = await getWorkspaceBillingSettings(workspaceId)
  return settings?.billedAccountUserId ?? null
}

function inWorkspaceScope(scope: WorkspaceScope): SQL | undefined {
  if (scope === 'all') return undefined
  return scope === 'archived'
    ? isNotNull(workspaceTable.archivedAt)
    : isNull(workspaceTable.archivedAt)
}

/**
 * The ids of the workspaces {@link listAccessibleWorkspaceRowsForUser} returns, as a subquery for
 * `inArray`, so a read filters by access in the database instead of loading every workspace an
 * organization admin reaches, one per member. With `adminOnly`, only those it returns as `admin`;
 * with `organizationId`, only that organization's.
 */
export function accessibleWorkspaceIdsQuery(
  userId: string,
  scope: WorkspaceScope = 'active',
  { adminOnly = false, organizationId }: { adminOnly?: boolean; organizationId?: string } = {}
) {
  const narrowed = and(
    inWorkspaceScope(scope),
    adminOnly ? isNull(workspaceTable.retiredAt) : undefined,
    organizationId ? eq(workspaceTable.organizationId, organizationId) : undefined
  )
  return db
    .select({ id: workspaceTable.id })
    .from(permissions)
    .innerJoin(workspaceTable, eq(permissions.entityId, workspaceTable.id))
    .where(
      and(
        eq(permissions.userId, userId),
        eq(permissions.entityType, 'workspace'),
        adminOnly ? eq(permissions.permissionType, 'admin') : undefined,
        narrowed
      )
    )
    .unionAll(
      db
        .select({ id: workspaceTable.id })
        .from(member)
        .innerJoin(workspaceTable, eq(workspaceTable.organizationId, member.organizationId))
        .where(and(eq(member.userId, userId), inArray(member.role, ORG_ADMIN_ROLES), narrowed))
    )
}

/**
 * Which of `workspaceIds` {@link listAccessibleWorkspaceRowsForUser} returns to `userId` as `admin`.
 * Each workspace is looked up once, however often it is named.
 */
export async function listAdministeredWorkspaceIds(
  userId: string,
  workspaceIds: readonly string[]
): Promise<Set<string>> {
  const uniqueIds = [...new Set(workspaceIds)]
  if (uniqueIds.length === 0) return new Set()
  const rows = await db
    .select({ id: workspaceTable.id })
    .from(workspaceTable)
    .where(
      and(
        inArray(workspaceTable.id, uniqueIds),
        inArray(
          workspaceTable.id,
          accessibleWorkspaceIdsQuery(userId, 'active', { adminOnly: true })
        )
      )
    )
  return new Set(rows.map(({ id }) => id))
}

/**
 * Workspaces the user administers purely through organization owner/admin role,
 * with no explicit permission row required. Empty when the user is not an org
 * owner/admin. Implements the workspace-permission inheritance model.
 */
async function getOrgAdminWorkspaceRows(
  userId: string,
  scope: WorkspaceScope = 'active',
  organizationId?: string,
  omitOtherMembersWorkspaces = false
): Promise<{
  /** The organization whose workspaces the viewer administers, if any. */
  organizationId: string | null
  rows: Array<typeof workspaceTable.$inferSelect>
}> {
  const [membership] = await db
    .select({ organizationId: member.organizationId, role: member.role })
    .from(member)
    .where(
      and(
        eq(member.userId, userId),
        organizationId ? eq(member.organizationId, organizationId) : undefined
      )
    )
    .limit(1)

  if (!membership || !isOrgAdminRole(membership.role)) {
    return { organizationId: null, rows: [] }
  }

  const rows = await db
    .select()
    .from(workspaceTable)
    .where(
      and(
        eq(workspaceTable.organizationId, membership.organizationId),
        inWorkspaceScope(scope),
        omitOtherMembersWorkspaces ? listedForOrganizationAdmin(userId) : undefined
      )
    )
    .orderBy(desc(workspaceTable.createdAt))
  return { organizationId: membership.organizationId, rows }
}

/**
 * Every workspace a user can access: explicit permission grants plus workspaces
 * derived from organization owner/admin role. Deduped with explicit rows first.
 */
export async function listAccessibleWorkspaceRowsForUser(
  userId: string,
  scope: WorkspaceScope = 'active',
  organizationId?: string,
  options: {
    /**
     * Leaves out other members' member workspaces that the viewer reaches only through their
     * organization role and has never opened, so an admin's own list does not grow with every
     * member.
     */
    omitDerivedMemberWorkspaces?: boolean
  } = {}
): Promise<
  Array<{
    workspace: typeof workspaceTable.$inferSelect
    permissionType: PermissionType
    /**
     * The viewer is an admin of this workspace's organization, so their admin
     * access is derived and cannot be given up — no permission row to delete.
     * True whether or not they also hold an explicit grant.
     */
    viaOrgAdmin: boolean
  }>
> {
  const explicit = await db
    .select({ workspace: workspaceTable, permissionType: permissions.permissionType })
    .from(permissions)
    .innerJoin(workspaceTable, eq(permissions.entityId, workspaceTable.id))
    .where(
      and(
        eq(permissions.userId, userId),
        eq(permissions.entityType, 'workspace'),
        inWorkspaceScope(scope)
      )
    )
    .orderBy(desc(workspaceTable.createdAt))

  const { organizationId: adminOrganizationId, rows: orgRows } = await getOrgAdminWorkspaceRows(
    userId,
    scope,
    organizationId,
    options.omitDerivedMemberWorkspaces ?? false
  )
  if (!adminOrganizationId) {
    return explicit.map((row) => readOnlyWhenRetired({ ...row, viaOrgAdmin: false }))
  }

  const seen = new Set(explicit.map((row) => row.workspace.id))

  /** By organization, so a grant on a workspace the derived list leaves out is still elevated. */
  const elevatedExplicit = explicit.map((row) =>
    row.workspace.organizationId === adminOrganizationId
      ? { ...row, permissionType: 'admin' as const, viaOrgAdmin: true }
      : { ...row, viaOrgAdmin: false }
  )
  const derived = orgRows
    .filter((ws) => !seen.has(ws.id))
    .map((ws) => ({ workspace: ws, permissionType: 'admin' as const, viaOrgAdmin: true }))

  return [...elevatedExplicit, ...derived]
    .map(readOnlyWhenRetired)
    .sort((a, b) => b.workspace.createdAt.getTime() - a.workspace.createdAt.getTime())
}

/**
 * The organization's live workspaces `userId` can open, as their own workspace list shows them:
 * their explicit grants, plus for an organization admin what their own list shows
 * ({@link listedForOrganizationAdmin}). Ids and names only, in one read.
 */
export async function listOrganizationWorkspaceNamesForUser(
  userId: string,
  organizationId: string,
  isOrganizationAdmin: boolean
): Promise<Array<{ id: string; name: string }>> {
  const granted = exists(
    db
      .select({ id: permissions.id })
      .from(permissions)
      .where(
        and(
          eq(permissions.entityType, 'workspace'),
          eq(permissions.entityId, workspaceTable.id),
          eq(permissions.userId, userId)
        )
      )
  )
  return db
    .select({ id: workspaceTable.id, name: workspaceTable.name })
    .from(workspaceTable)
    .where(
      and(
        eq(workspaceTable.organizationId, organizationId),
        isNull(workspaceTable.archivedAt),
        isOrganizationAdmin ? or(granted, listedForOrganizationAdmin(userId)) : granted
      )
    )
}

/**
 * One page, by id, of the organization's live workspaces `userId` reaches: their explicit grants,
 * plus for an organization admin what their own list shows ({@link listedForOrganizationAdmin}).
 * A search matches the workspace name, and for an admin also its member's name or email. Naming a
 * workspace or searching widens an admin's page to every workspace of the organization,
 * so they can find any member's workspace without the list growing with every member.
 */
export async function listOrganizationWorkspacePageForUser({
  userId,
  organizationId,
  isOrganizationAdmin,
  workspaceId,
  search,
  afterId,
  limit,
}: {
  userId: string
  organizationId: string
  isOrganizationAdmin: boolean
  workspaceId?: string
  search?: string
  afterId?: string
  limit: number
}): Promise<
  Array<{
    workspace: { id: string; name: string; allowPersonalApiKeys: boolean }
    permissionType: PermissionType
  }>
> {
  const granted = isNotNull(permissions.id)
  const reachable = !isOrganizationAdmin
    ? granted
    : workspaceId || search
      ? undefined
      : or(granted, listedForOrganizationAdmin(userId))
  const rows = await db
    .select({
      id: workspaceTable.id,
      name: workspaceTable.name,
      allowPersonalApiKeys: workspaceTable.allowPersonalApiKeys,
      retiredAt: workspaceTable.retiredAt,
      permissionType: permissions.permissionType,
    })
    .from(workspaceTable)
    .leftJoin(
      permissions,
      and(
        eq(permissions.entityId, workspaceTable.id),
        eq(permissions.entityType, 'workspace'),
        eq(permissions.userId, userId)
      )
    )
    .leftJoin(user, eq(user.id, workspaceTable.memberUserId))
    .where(
      and(
        eq(workspaceTable.organizationId, organizationId),
        isNull(workspaceTable.archivedAt),
        reachable,
        workspaceId ? eq(workspaceTable.id, workspaceId) : undefined,
        isOrganizationAdmin
          ? workspaceOrMemberSearch(search)
          : searchFilter(workspaceTable.name, search),
        afterId ? gt(workspaceTable.id, afterId) : undefined
      )
    )
    .orderBy(asc(workspaceTable.id))
    .limit(limit)
  return rows.map(({ retiredAt, permissionType, ...workspace }) =>
    readOnlyWhenRetired({
      workspace: { ...workspace, retiredAt },
      permissionType: isOrganizationAdmin ? 'admin' : (permissionType ?? 'read'),
    })
  )
}

/** A retired workspace is read-only for everyone, so lists show the role that actually applies. */
function readOnlyWhenRetired<
  R extends { workspace: { retiredAt: Date | null }; permissionType: PermissionType },
>(row: R): R {
  return row.workspace.retiredAt ? { ...row, permissionType: 'read' } : row
}

export interface ReassignBilledAccountResult {
  reassigned: Array<{ workspaceId: string; newBilledAccountUserId: string }>
  unresolved: string[]
}

export interface ReassignWorkflowOwnershipResult {
  reassigned: Array<{ workspaceId: string; newWorkflowUserId: string; workflowCount: number }>
  unresolved: string[]
}

export const WORKSPACE_BILLING_ACCOUNT_REMOVAL_ERROR =
  'Cannot remove the workspace billing account. Please reassign billing first.'

export class WorkspaceBillingAccountRemovalError extends Error {
  constructor() {
    super(WORKSPACE_BILLING_ACCOUNT_REMOVAL_ERROR)
    this.name = 'WorkspaceBillingAccountRemovalError'
  }
}

export async function transferWorkspaceOwnershipToBilledAccountForMemberRemovalTx({
  tx,
  workspaceId,
  departingUserId,
}: {
  tx: DbOrTx
  workspaceId: string
  departingUserId: string
}): Promise<boolean> {
  const [workspaceRow] = await tx
    .select({
      ownerId: workspaceTable.ownerId,
      billedAccountUserId: workspaceTable.billedAccountUserId,
    })
    .from(workspaceTable)
    .where(eq(workspaceTable.id, workspaceId))
    .limit(1)

  if (!workspaceRow || workspaceRow.ownerId !== departingUserId) {
    return false
  }

  const newOwnerId = workspaceRow.billedAccountUserId
  if (!newOwnerId || newOwnerId === departingUserId) {
    throw new WorkspaceBillingAccountRemovalError()
  }

  await tx
    .update(workspaceTable)
    .set({ ownerId: newOwnerId, updatedAt: new Date() })
    .where(eq(workspaceTable.id, workspaceId))

  const [existingNewOwnerPermission] = await tx
    .select({ id: permissions.id })
    .from(permissions)
    .where(
      and(
        eq(permissions.userId, newOwnerId),
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId)
      )
    )
    .limit(1)

  if (existingNewOwnerPermission) {
    await tx
      .update(permissions)
      .set({ permissionType: 'admin', updatedAt: new Date() })
      .where(eq(permissions.id, existingNewOwnerPermission.id))
    return true
  }

  const now = new Date()
  await tx.insert(permissions).values({
    id: generateId(),
    userId: newOwnerId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
    createdAt: now,
    updatedAt: now,
  })

  return true
}

/**
 * Reassigns workflows owned by a user who is about to lose access to one or more workspaces.
 *
 * Custom blocks and workflow ownership resolve through `workflow.userId`, so that identity must
 * remain an active workspace identity. The new owner is marked a stand-in: they made none of
 * these workflows, so runs with no caller stop reading personal variables. The
 * replacement is the workspace billed account: the same stable identity used for server-side
 * billing/permission actor resolution, and one the member-removal routes protect from removal.
 */
export async function reassignWorkflowOwnershipForWorkspaceMemberRemovalTx({
  tx,
  workspaceIds,
  departingUserId,
}: {
  tx: DbOrTx
  workspaceIds: string[]
  departingUserId: string
}): Promise<ReassignWorkflowOwnershipResult> {
  const uniqueWorkspaceIds = Array.from(new Set(workspaceIds.filter(Boolean)))
  if (uniqueWorkspaceIds.length === 0) {
    return { reassigned: [], unresolved: [] }
  }

  const workspaceRows = await tx
    .select({
      id: workspaceTable.id,
      billedAccountUserId: workspaceTable.billedAccountUserId,
    })
    .from(workspaceTable)
    .where(inArray(workspaceTable.id, uniqueWorkspaceIds))

  const reassigned: ReassignWorkflowOwnershipResult['reassigned'] = []
  const unresolved: string[] = []
  const reassignmentWorkspaceIds: string[] = []
  const workflowCounts = await tx
    .select({
      workspaceId: workflow.workspaceId,
      workflowCount: count(workflow.id),
    })
    .from(workflow)
    .where(
      and(eq(workflow.userId, departingUserId), inArray(workflow.workspaceId, uniqueWorkspaceIds))
    )
    .groupBy(workflow.workspaceId)

  const workflowCountsByWorkspaceId = new Map<string, number>()
  for (const { workspaceId, workflowCount } of workflowCounts) {
    if (!workspaceId || workflowCount === 0) continue
    workflowCountsByWorkspaceId.set(workspaceId, workflowCount)
  }

  for (const ws of workspaceRows) {
    const workflowCount = workflowCountsByWorkspaceId.get(ws.id) ?? 0
    if (workflowCount === 0) {
      continue
    }

    const replacementUserId =
      ws.billedAccountUserId !== departingUserId ? ws.billedAccountUserId : null

    if (!replacementUserId) {
      unresolved.push(ws.id)
      continue
    }

    reassignmentWorkspaceIds.push(ws.id)
  }

  if (reassignmentWorkspaceIds.length > 0) {
    await tx
      .update(workflow)
      .set({
        userId: sql<string>`(
          select ${workspaceTable.billedAccountUserId}
          from ${workspaceTable}
          where ${workspaceTable.id} = ${workflow.workspaceId}
        )`,
        ownerIsStandIn: true,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(workflow.userId, departingUserId),
          inArray(workflow.workspaceId, reassignmentWorkspaceIds)
        )
      )

    const billedAccountByWorkspaceId = new Map(
      workspaceRows.map((ws) => [ws.id, ws.billedAccountUserId])
    )
    for (const workspaceId of reassignmentWorkspaceIds) {
      const workflowCount = workflowCountsByWorkspaceId.get(workspaceId) ?? 0
      const newWorkflowUserId = billedAccountByWorkspaceId.get(workspaceId)
      if (!newWorkflowUserId) continue
      reassigned.push({
        workspaceId,
        newWorkflowUserId,
        workflowCount,
      })
    }
  }

  if (reassigned.length > 0 || unresolved.length > 0) {
    logger.info('Reassigned workflow ownership for removed workspace member', {
      departingUserId,
      reassigned,
      unresolved,
    })
  }

  return { reassigned, unresolved }
}

/** Resolves the billing replacement consistently for deletion previews and transactional handoff. */
export async function findWorkspaceBillingReplacement(
  executor: DbOrTx,
  ws: { id: string; ownerId: string },
  departingUserId: string
): Promise<string | null> {
  let replacement: string | null = ws.ownerId !== departingUserId ? ws.ownerId : null

  if (!replacement) {
    const [admin] = await executor
      .select({ userId: permissions.userId })
      .from(permissions)
      .where(
        and(
          eq(permissions.entityType, 'workspace'),
          eq(permissions.entityId, ws.id),
          eq(permissions.permissionType, 'admin'),
          ne(permissions.userId, departingUserId)
        )
      )
      .limit(1)

    replacement = admin?.userId ?? null
  }

  return replacement
}

/** Plans the existing owner/admin replacement policy before a compound payer transfer takes locks. */
export async function planBilledAccountReassignmentsForUser(
  departingUserId: string,
  executor: DbOrTx,
  options: { excludeWorkspaceIds?: string[]; lockRows?: boolean } = {}
): Promise<{ changes: ChangeWorkspaceStoragePayerParams[]; unresolved: string[] }> {
  const query = executor
    .select({
      id: workspaceTable.id,
      ownerId: workspaceTable.ownerId,
      organizationId: workspaceTable.organizationId,
    })
    .from(workspaceTable)
    .where(
      and(
        eq(workspaceTable.billedAccountUserId, departingUserId),
        options.excludeWorkspaceIds?.length
          ? notInArray(workspaceTable.id, options.excludeWorkspaceIds)
          : undefined
      )
    )
  const billedWorkspaces = options.lockRows
    ? await query.orderBy(workspaceTable.id).for('no key update')
    : await query

  if (billedWorkspaces.length === 0) {
    return { changes: [], unresolved: [] }
  }

  const changes: ChangeWorkspaceStoragePayerParams[] = []
  const unresolved: string[] = []

  for (const ws of billedWorkspaces) {
    const replacement = await findWorkspaceBillingReplacement(executor, ws, departingUserId)
    if (!replacement) {
      unresolved.push(ws.id)
      continue
    }

    changes.push({
      workspaceId: ws.id,
      organizationId: ws.organizationId,
      billedAccountUserId: replacement,
      expectedCurrentPayer: {
        organizationId: ws.organizationId,
        billedAccountUserId: departingUserId,
      },
    })
  }
  return { changes, unresolved }
}

/**
 * Reassigns `billedAccountUserId` on every workspace that points to `departingUserId` to
 * another eligible user, so the user can be deleted without violating the `workspace.billed_account_user_id`
 * foreign key (`ON DELETE NO ACTION`).
 *
 * Preference order for the replacement:
 *  1. The workspace owner (if different from the departing user)
 *  2. Any existing workspace admin
 *
 * Returns the list of workspaces that could not be reassigned (no owner + no admin). Callers should
 * block user deletion when `unresolved.length > 0` so we never leave an orphaned billing reference.
 *
 * Pass `executor` to enroll the handover in a caller-owned transaction — account
 * deletion does, so a later failure in the same transaction rolls the transfers
 * back instead of leaving a workspace reassigned for a deletion that never
 * happened. The per-workspace `transaction` call below becomes a savepoint in
 * that case, preserving the payer-ledger atomicity it exists for.
 */
export async function reassignBilledAccountForUser(
  departingUserId: string,
  executor: DbOrTx = db
): Promise<ReassignBilledAccountResult> {
  const { changes, unresolved } = await planBilledAccountReassignmentsForUser(
    departingUserId,
    executor
  )
  const reassigned: ReassignBilledAccountResult['reassigned'] = []
  for (const change of changes) {
    await executor.transaction(async (tx) => {
      await changeWorkspaceStoragePayerInTx(tx, change)
      await tx
        .update(workspaceTable)
        .set({ updatedAt: new Date() })
        .where(eq(workspaceTable.id, change.workspaceId))
    })
    reassigned.push({
      workspaceId: change.workspaceId,
      newBilledAccountUserId: change.billedAccountUserId,
    })
  }

  if (reassigned.length > 0) {
    logger.info('Reassigned workspace billed account for departing user', {
      departingUserId,
      reassignedCount: reassigned.length,
      unresolvedCount: unresolved.length,
    })
  }

  return { reassigned, unresolved }
}

export interface ReassignOwnedWorkspacesResult {
  reassigned: Array<{ workspaceId: string; newOwnerId: string }>
  unresolved: string[]
}

/**
 * Reassigns `ownerId` on every workspace owned by `departingUserId` to another
 * eligible user, so the user can be deleted without the `workspace.owner_id`
 * `ON DELETE CASCADE` silently deleting their workspaces.
 *
 * Preference order for the replacement:
 *  1. The workspace billed account (if different from the departing user)
 *  2. Any other workspace admin
 *
 * Returns workspaces that could not be reassigned (no distinct billed account and
 * no other admin). Callers MUST block user deletion when `unresolved.length > 0`
 * so the cascade can never nuke a workspace.
 *
 * Takes the same optional `executor` as {@link reassignBilledAccountForUser}, for
 * the same reason: account deletion runs both inside one transaction so a partial
 * teardown cannot leave ownership transferred for a deletion that was refused.
 */
export async function reassignOwnedWorkspacesForUser(
  departingUserId: string,
  executor: DbOrTx = db
): Promise<ReassignOwnedWorkspacesResult> {
  const ownedWorkspaces = await executor
    .select({
      id: workspaceTable.id,
      billedAccountUserId: workspaceTable.billedAccountUserId,
    })
    .from(workspaceTable)
    .where(eq(workspaceTable.ownerId, departingUserId))

  if (ownedWorkspaces.length === 0) {
    return { reassigned: [], unresolved: [] }
  }

  const reassigned: ReassignOwnedWorkspacesResult['reassigned'] = []
  const unresolved: string[] = []

  for (const ws of ownedWorkspaces) {
    let replacement: string | null =
      ws.billedAccountUserId !== departingUserId ? ws.billedAccountUserId : null

    if (!replacement) {
      const [admin] = await executor
        .select({ userId: permissions.userId })
        .from(permissions)
        .where(
          and(
            eq(permissions.entityType, 'workspace'),
            eq(permissions.entityId, ws.id),
            eq(permissions.permissionType, 'admin'),
            ne(permissions.userId, departingUserId)
          )
        )
        .limit(1)

      replacement = admin?.userId ?? null
    }

    if (!replacement) {
      unresolved.push(ws.id)
      continue
    }

    const now = new Date()
    await executor
      .update(workspaceTable)
      .set({ ownerId: replacement, updatedAt: now })
      .where(eq(workspaceTable.id, ws.id))

    // Owners are admins — guarantee the new owner holds an admin permission row.
    await executor
      .insert(permissions)
      .values({
        id: generateId(),
        userId: replacement,
        entityType: 'workspace',
        entityId: ws.id,
        permissionType: 'admin',
        createdAt: now,
        updatedAt: now,
      })
      .onConflictDoUpdate({
        target: [permissions.userId, permissions.entityType, permissions.entityId],
        set: { permissionType: 'admin', updatedAt: now },
      })

    reassigned.push({ workspaceId: ws.id, newOwnerId: replacement })
  }

  if (reassigned.length > 0) {
    logger.info('Reassigned workspace ownership for departing user', {
      departingUserId,
      reassignedCount: reassigned.length,
      unresolvedCount: unresolved.length,
    })
  }

  return { reassigned, unresolved }
}
