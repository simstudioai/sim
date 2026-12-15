import { db } from '@sim/db'
import { credential, credentialMember, member, permissions, user } from '@sim/db/schema'
import type { PermissionType } from '@sim/platform-authz/workspace'
import { generateId } from '@sim/utils/id'
import { and, eq, exists, inArray, notInArray, or, type SQL, sql } from 'drizzle-orm'
import {
  type CursorKey,
  keysetColumns,
  keysetPage,
  type ListSortOrder,
  listOrderBy,
  resumeKeyset,
  textKey,
} from '@/lib/api/list-query'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  isSharedCredentialType,
  lockCredentialForAdminWrite,
  requireOrdinaryCredentialType,
} from '@/lib/credentials/access'
import type { CredentialAuthorizationContext } from '@/lib/credentials/application/authorized-credential-use-case'
import type { CredentialRow } from '@/lib/credentials/queries'
import type { DbTransaction } from '@/lib/db/types'
import { inheritsOrganizationAdmin } from '@/lib/organizations/team-only'
import {
  getUserEntityPermissions,
  getUsersWithPermissions,
  getWorkspaceWithOwner,
} from '@/lib/workspaces/permissions/utils'

export interface CredentialMemberView {
  id: string
  userId: string
  role: 'admin' | 'member'
  status: 'active' | 'pending' | 'revoked'
  joinedAt: Date | null
  userName: string | null
  userEmail: string | null
  userImage: string | null
  roleSource: 'explicit' | 'workspace-admin'
  /**
   * Whether the user holds an active explicit admin grant, independent of any
   * inherited workspace-admin role. This is what the last-admin guards count.
   */
  explicitAdmin: boolean
}

/**
 * Effective credential membership. `includeInheritedAdmins: false` drops organization admins whose
 * only tie to the credential is inherited access to its workspace; see `canViewInheritedAdmins`.
 */
export async function listCredentialMembers(
  credential: CredentialRow,
  { includeInheritedAdmins }: { includeInheritedAdmins: boolean }
): Promise<CredentialMemberView[]> {
  if (!credential.workspaceId) throw new OrchestrationError('not_found', 'Credential not found')
  const explicitMembers = await db
    .select({
      id: credentialMember.id,
      userId: credentialMember.userId,
      role: credentialMember.role,
      status: credentialMember.status,
      joinedAt: credentialMember.joinedAt,
      userName: user.name,
      userEmail: user.email,
      userImage: user.image,
    })
    .from(credentialMember)
    .innerJoin(user, eq(credentialMember.userId, user.id))
    .where(eq(credentialMember.credentialId, credential.id))

  const byUser = new Map<string, CredentialMemberView>(
    explicitMembers.map((member) => [
      member.userId,
      {
        ...member,
        roleSource: 'explicit' as const,
        explicitAdmin: member.role === 'admin' && member.status === 'active',
      },
    ])
  )

  if (isSharedCredentialType(credential.type)) {
    const workspaceMembers = await getUsersWithPermissions(credential.workspaceId)
    for (const workspaceMember of workspaceMembers) {
      if (workspaceMember.permissionType !== 'admin') continue
      const existing = byUser.get(workspaceMember.userId)
      if (existing) {
        existing.role = 'admin'
        existing.status = 'active'
        existing.roleSource = 'workspace-admin'
      } else if (includeInheritedAdmins || workspaceMember.hasWorkspaceGrant) {
        byUser.set(workspaceMember.userId, {
          id: `workspace-admin-${workspaceMember.userId}`,
          userId: workspaceMember.userId,
          role: 'admin',
          status: 'active',
          joinedAt: null,
          userName: workspaceMember.name,
          userEmail: workspaceMember.email,
          userImage: workspaceMember.image ?? null,
          roleSource: 'workspace-admin',
          explicitAdmin: false,
        })
      }
    }
  }

  return Array.from(byUser.values())
}

export interface CredentialMemberPageInput {
  limit: number
  sortBy: 'email' | 'name'
  sortOrder: ListSortOrder
  cursorKeys?: CursorKey[]
}

/** Reads effective credential membership with a bounded SQL keyset. */
export async function listCredentialMembersPage(
  context: CredentialAuthorizationContext,
  input: CredentialMemberPageInput & { includeInheritedAdmins: boolean }
) {
  const hasWorkspaceGrant = (grant?: SQL) =>
    exists(
      db
        .select({ found: sql`1` })
        .from(permissions)
        .where(
          and(
            eq(permissions.userId, user.id),
            eq(permissions.entityType, 'workspace'),
            eq(permissions.entityId, context.workspaceId),
            grant
          )
        )
    )
  const workspaceAdmin = hasWorkspaceGrant(eq(permissions.permissionType, 'admin'))
  const organizationAdmin = context.workspaceOrganizationId
    ? exists(
        db
          .select({ found: sql`1` })
          .from(member)
          .where(
            and(
              eq(member.userId, user.id),
              eq(member.organizationId, context.workspaceOrganizationId),
              inheritsOrganizationAdmin()
            )
          )
      )
    : sql`false`
  const inheritedAdmin = isSharedCredentialType(context.credential.type)
    ? sql<boolean>`(${workspaceAdmin} or ${organizationAdmin})`
    : sql<boolean>`false`
  const listedAdmin = input.includeInheritedAdmins
    ? inheritedAdmin
    : and(inheritedAdmin, hasWorkspaceGrant())
  const sortKeys = [
    input.sortBy === 'name'
      ? textKey(user.name, (row: CredentialMemberView) => row.userName ?? '')
      : textKey(user.email, (row: CredentialMemberView) => row.userEmail ?? ''),
    textKey(user.id, (row: CredentialMemberView) => row.userId),
  ]
  const rows = await db
    .select({
      id: sql<string>`coalesce(${credentialMember.id}, 'workspace-admin-' || ${user.id})`,
      userId: user.id,
      role: sql<
        'admin' | 'member'
      >`case when ${inheritedAdmin} then 'admin' else ${credentialMember.role} end`,
      status: sql<
        'active' | 'pending' | 'revoked'
      >`case when ${inheritedAdmin} then 'active' else ${credentialMember.status} end`,
      joinedAt: credentialMember.joinedAt,
      userName: user.name,
      userEmail: user.email,
      userImage: user.image,
      roleSource: sql<
        'explicit' | 'workspace-admin'
      >`case when ${inheritedAdmin} then 'workspace-admin' else 'explicit' end`,
      explicitAdmin: sql<boolean>`coalesce(${credentialMember.role} = 'admin' and ${credentialMember.status} = 'active', false)`,
    })
    .from(user)
    .leftJoin(
      credentialMember,
      and(
        eq(credentialMember.userId, user.id),
        eq(credentialMember.credentialId, context.credential.id)
      )
    )
    .where(
      and(
        or(sql`${credentialMember.id} is not null`, listedAdmin),
        resumeKeyset(sortKeys, input.cursorKeys, input.sortOrder)
      )
    )
    .orderBy(...listOrderBy(keysetColumns(sortKeys), input.sortOrder))
    .limit(input.limit + 1)
  const page = keysetPage(sortKeys, rows, input.limit)
  return { members: page.data, nextCursorKeys: page.nextCursorKeys }
}

/**
 * Each person's effective role on the credential's workspace (an explicit grant, or admin when
 * they administer the workspace's team), read in two set-based queries inside the caller's
 * transaction after it locked the credential, so a person removed or demoted meanwhile is seen as
 * they are now.
 */
async function readWorkspaceRolesTx(
  tx: DbTransaction,
  workspaceId: string,
  userIds: Iterable<string>
): Promise<Map<string, PermissionType | null>> {
  const ids = [...new Set(userIds)]
  const roles = new Map<string, PermissionType | null>(ids.map((userId) => [userId, null]))
  const ws = await getWorkspaceWithOwner(workspaceId, { executor: tx })
  if (!ws || ids.length === 0) return roles
  const explicit = await tx
    .select({ userId: permissions.userId, permissionType: permissions.permissionType })
    .from(permissions)
    .where(
      and(
        inArray(permissions.userId, ids),
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, workspaceId)
      )
    )
  const organizationAdmins = ws.organizationId
    ? await tx
        .select({ userId: member.userId })
        .from(member)
        .where(
          and(
            inArray(member.userId, ids),
            eq(member.organizationId, ws.organizationId),
            inheritsOrganizationAdmin()
          )
        )
    : []
  for (const row of explicit) roles.set(row.userId, row.permissionType)
  for (const row of organizationAdmins) roles.set(row.userId, 'admin')
  return roles
}

/**
 * Locks the credential for a membership write and re-checks, under that lock, that the actor is
 * still one of its admins (`lockCredentialForAdminWrite`).
 */
async function lockAsCredentialAdmin(
  tx: DbTransaction,
  credentialId: string,
  actorUserId: string
) {
  const access = await lockCredentialForAdminWrite(tx, { credentialId, userId: actorUserId })
  if (access === 'not_found') throw new OrchestrationError('not_found', 'Credential not found')
  if (access === 'not_admin')
    throw new OrchestrationError('forbidden', 'Credential admin permission required')
}

/** Why a grant is refused: to someone outside the workspace, or below admin to a workspace admin. */
function grantRefusal(
  workspaceRole: PermissionType | null,
  role: 'admin' | 'member'
): string | null {
  if (workspaceRole === null) return 'Target user must belong to the credential workspace'
  if (workspaceRole === 'admin' && role !== 'admin')
    return 'Workspace admins are automatically credential admins and cannot be demoted'
  return null
}

function assertGrantsAllowed(
  grants: Iterable<readonly [string, 'admin' | 'member']>,
  roles: ReadonlyMap<string, PermissionType | null>
) {
  for (const [userId, role] of grants) {
    const refusal = grantRefusal(roles.get(userId) ?? null, role)
    if (refusal) throw new OrchestrationError('validation', refusal)
  }
}

export interface UpsertCredentialMemberParams {
  credential: CredentialRow
  actorUserId: string
  targetUserId: string
  role: 'admin' | 'member'
}

export interface UpsertCredentialMemberResult {
  created: boolean
  previousRole?: 'admin' | 'member'
}

export async function upsertCredentialMember(
  params: UpsertCredentialMemberParams
): Promise<UpsertCredentialMemberResult> {
  const workspaceId = params.credential.workspaceId
  if (!workspaceId) throw new OrchestrationError('not_found', 'Credential not found')
  if (!isSharedCredentialType(params.credential.type)) {
    throw new OrchestrationError('validation', 'Personal credentials cannot be shared')
  }

  return db.transaction(async (tx) => {
    await lockAsCredentialAdmin(tx, params.credential.id, params.actorUserId)
    assertGrantsAllowed(
      [[params.targetUserId, params.role]],
      await readWorkspaceRolesTx(tx, workspaceId, [params.targetUserId])
    )
    const [existing] = await tx
      .select({ id: credentialMember.id, role: credentialMember.role })
      .from(credentialMember)
      .where(
        and(
          eq(credentialMember.credentialId, params.credential.id),
          eq(credentialMember.userId, params.targetUserId)
        )
      )
      .limit(1)
      .for('update')
    const now = new Date()
    if (existing) {
      await tx
        .update(credentialMember)
        .set({ role: params.role, status: 'active', updatedAt: now })
        .where(eq(credentialMember.id, existing.id))
      return { created: false, previousRole: existing.role }
    }
    await tx.insert(credentialMember).values({
      id: generateId(),
      credentialId: params.credential.id,
      userId: params.targetUserId,
      role: params.role,
      status: 'active',
      joinedAt: now,
      invitedBy: params.actorUserId,
      createdAt: now,
      updatedAt: now,
    })
    return { created: true }
  })
}

export interface AddCredentialMembersResult {
  added: string[]
  roleChanged: { userId: string; fromRole: 'admin' | 'member'; toRole: 'admin' | 'member' }[]
  /** People who already held this role; nothing was written for them. */
  unchanged: string[]
  /** People refused one by one, with why; the rest were still granted. */
  refused: { userId: string; reason: string }[]
}

/**
 * Grants several people the same role on a shared credential in one transaction. Each person is
 * judged on their own: someone outside the workspace, or a workspace admin offered less than admin,
 * is reported in `refused` while everyone else is granted, so one bad address never blocks the rest.
 * Anything else that fails rolls the whole change back.
 */
export async function addCredentialMembers(params: {
  credential: CredentialRow
  actorUserId: string
  userIds: readonly string[]
  role: 'admin' | 'member'
}): Promise<AddCredentialMembersResult> {
  const workspaceId = params.credential.workspaceId
  if (!workspaceId) throw new OrchestrationError('not_found', 'Credential not found')
  if (!isSharedCredentialType(params.credential.type))
    throw new OrchestrationError('validation', 'Personal credentials cannot be shared')
  const userIds = [...new Set(params.userIds)]

  return db.transaction(async (tx) => {
    await lockAsCredentialAdmin(tx, params.credential.id, params.actorUserId)
    const workspaceRoles = await readWorkspaceRolesTx(tx, workspaceId, userIds)
    const existing = await tx
      .select({
        id: credentialMember.id,
        userId: credentialMember.userId,
        role: credentialMember.role,
        status: credentialMember.status,
      })
      .from(credentialMember)
      .where(
        and(
          eq(credentialMember.credentialId, params.credential.id),
          inArray(credentialMember.userId, userIds)
        )
      )
      .for('update')
    const current = new Map(existing.map((row) => [row.userId, row]))
    const now = new Date()
    const result: AddCredentialMembersResult = {
      added: [],
      roleChanged: [],
      unchanged: [],
      refused: [],
    }
    for (const userId of userIds) {
      const refusal = grantRefusal(workspaceRoles.get(userId) ?? null, params.role)
      if (refusal) {
        result.refused.push({ userId, reason: refusal })
        continue
      }
      const row = current.get(userId)
      if (row && row.status === 'active' && row.role === params.role) {
        result.unchanged.push(userId)
        continue
      }
      if (row) {
        await tx
          .update(credentialMember)
          .set({ role: params.role, status: 'active', updatedAt: now })
          .where(eq(credentialMember.id, row.id))
        if (row.status === 'active')
          result.roleChanged.push({ userId, fromRole: row.role, toRole: params.role })
        else result.added.push(userId)
        continue
      }
      await tx.insert(credentialMember).values({
        id: generateId(),
        credentialId: params.credential.id,
        userId,
        role: params.role,
        status: 'active',
        joinedAt: now,
        invitedBy: params.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      result.added.push(userId)
    }
    return result
  })
}

export interface CredentialMemberGrant {
  userId: string
  role: 'admin' | 'member'
}

export interface SetCredentialMembersResult {
  added: CredentialMemberGrant[]
  roleChanged: { userId: string; fromRole: 'admin' | 'member'; toRole: 'admin' | 'member' }[]
  removed: string[]
}

/**
 * Makes a shared credential's explicit grants exactly `members` in one transaction: grants the
 * people it names, changes the roles that differ, and revokes everyone else's active or pending
 * grant. Every target is validated before anything is written, so one invalid person applies
 * nothing. Workspace admins are credential admins by inheritance: they cannot be demoted, and a
 * grant of theirs the list leaves out stays as it is. A credential that had an active explicit
 * admin keeps one.
 */
export async function setCredentialMembers(params: {
  credential: CredentialRow
  actorUserId: string
  members: readonly CredentialMemberGrant[]
}): Promise<SetCredentialMembersResult> {
  const workspaceId = params.credential.workspaceId
  if (!workspaceId) throw new OrchestrationError('not_found', 'Credential not found')
  if (!isSharedCredentialType(params.credential.type))
    throw new OrchestrationError('validation', 'Personal credentials cannot be shared')
  const desired = new Map(params.members.map((grant) => [grant.userId, grant.role]))
  if (desired.size !== params.members.length)
    throw new OrchestrationError('validation', 'Each person can be listed only once')

  return db.transaction(async (tx) => {
    await lockAsCredentialAdmin(tx, params.credential.id, params.actorUserId)
    const existing = await tx
      .select({
        id: credentialMember.id,
        userId: credentialMember.userId,
        role: credentialMember.role,
        status: credentialMember.status,
      })
      .from(credentialMember)
      .where(eq(credentialMember.credentialId, params.credential.id))
      .for('update')
    const workspaceRoles = await readWorkspaceRolesTx(
      tx,
      workspaceId,
      new Set([...desired.keys(), ...existing.map((row) => row.userId)])
    )
    assertGrantsAllowed(desired, workspaceRoles)
    const current = new Map(existing.map((row) => [row.userId, row]))
    const retained = existing.filter((row) => row.status !== 'revoked')
    const unlisted = retained.filter((row) => !desired.has(row.userId))
    const inherited = unlisted.filter((row) => workspaceRoles.get(row.userId) === 'admin')
    const removed = unlisted.filter((row) => workspaceRoles.get(row.userId) !== 'admin')
    const isActiveAdmin = (row: (typeof existing)[number]) =>
      row.status === 'active' && row.role === 'admin'
    const keepsAdmin =
      inherited.some(isActiveAdmin) ||
      [...desired].some(([userId, role]) => {
        const row = current.get(userId)
        return role === 'admin' && (!row || row.status !== 'pending' || row.role !== 'admin')
      })
    const hadAdmin = retained.some(isActiveAdmin)
    if (hadAdmin && !keepsAdmin)
      throw new OrchestrationError('validation', 'Cannot remove the last admin')

    const now = new Date()
    const result: SetCredentialMembersResult = { added: [], roleChanged: [], removed: [] }
    for (const [userId, role] of desired) {
      const row = current.get(userId)
      if (row && row.status !== 'revoked' && row.role === role) continue
      if (row) {
        await tx
          .update(credentialMember)
          .set({ role, status: 'active', updatedAt: now })
          .where(eq(credentialMember.id, row.id))
        if (row.status === 'revoked') result.added.push({ userId, role })
        else result.roleChanged.push({ userId, fromRole: row.role, toRole: role })
        continue
      }
      await tx.insert(credentialMember).values({
        id: generateId(),
        credentialId: params.credential.id,
        userId,
        role,
        status: 'active',
        joinedAt: now,
        invitedBy: params.actorUserId,
        createdAt: now,
        updatedAt: now,
      })
      result.added.push({ userId, role })
    }
    if (removed.length) {
      await tx
        .update(credentialMember)
        .set({ status: 'revoked', updatedAt: now })
        .where(
          inArray(
            credentialMember.id,
            removed.map((row) => row.id)
          )
        )
      result.removed = removed.map((row) => row.userId)
    }
    return result
  })
}

export async function removeCredentialMember(params: {
  credential: CredentialRow
  targetUserId: string
}): Promise<void> {
  if (!params.credential.workspaceId)
    throw new OrchestrationError('not_found', 'Credential not found')
  if (params.credential.type === 'personal_token')
    throw new OrchestrationError('validation', 'Personal tokens do not have shared members')
  const [target] = await db
    .select({ id: credentialMember.id, role: credentialMember.role })
    .from(credentialMember)
    .where(
      and(
        eq(credentialMember.credentialId, params.credential.id),
        eq(credentialMember.userId, params.targetUserId),
        eq(credentialMember.status, 'active')
      )
    )
    .limit(1)
  if (!target) throw new OrchestrationError('not_found', 'Member not found')

  if (isSharedCredentialType(params.credential.type)) {
    const targetWorkspacePermission = await getUserEntityPermissions(
      params.targetUserId,
      'workspace',
      params.credential.workspaceId
    )
    if (targetWorkspacePermission === 'admin') {
      throw new OrchestrationError(
        'validation',
        'Workspace admins are automatically credential admins and cannot be removed'
      )
    }
  }

  const revoked = await db.transaction(async (tx) => {
    const [lockedCredential] = await tx
      .select({ id: credential.id })
      .from(credential)
      .where(eq(credential.id, params.credential.id))
      .limit(1)
      .for('update')
    if (!lockedCredential) throw new OrchestrationError('not_found', 'Credential not found')
    const [activeTarget] = await tx
      .select({ id: credentialMember.id, role: credentialMember.role })
      .from(credentialMember)
      .where(
        and(
          eq(credentialMember.credentialId, lockedCredential.id),
          eq(credentialMember.userId, params.targetUserId),
          eq(credentialMember.status, 'active')
        )
      )
      .limit(1)
      .for('update')
    if (!activeTarget) throw new OrchestrationError('not_found', 'Member not found')
    if (!isSharedCredentialType(params.credential.type) && activeTarget.role === 'admin') {
      const activeAdmins = await tx
        .select({ id: credentialMember.id })
        .from(credentialMember)
        .where(
          and(
            eq(credentialMember.credentialId, params.credential.id),
            eq(credentialMember.role, 'admin'),
            eq(credentialMember.status, 'active')
          )
        )
        .for('update')
      if (activeAdmins.length <= 1) return false
    }
    const removed = await tx
      .update(credentialMember)
      .set({ status: 'revoked', updatedAt: new Date() })
      .where(and(eq(credentialMember.id, activeTarget.id), eq(credentialMember.status, 'active')))
      .returning({ id: credentialMember.id })
    if (!removed.length) throw new OrchestrationError('not_found', 'Member not found')
    return true
  })
  if (!revoked) throw new OrchestrationError('validation', 'Cannot remove the last admin')
}

export async function listCredentialMembershipsForUser(userId: string) {
  const rows = await db
    .select({
      membershipId: credentialMember.id,
      credentialId: credential.id,
      workspaceId: credential.workspaceId,
      type: credential.type,
      displayName: credential.displayName,
      providerId: credential.providerId,
      role: credentialMember.role,
      status: credentialMember.status,
      joinedAt: credentialMember.joinedAt,
    })
    .from(credentialMember)
    .innerJoin(credential, eq(credentialMember.credentialId, credential.id))
    .where(
      and(
        eq(credentialMember.userId, userId),
        notInArray(credential.type, ['managed_oauth', 'managed_mcp'])
      )
    )
  return rows.flatMap((row) =>
    row.workspaceId
      ? [{ ...row, workspaceId: row.workspaceId, type: requireOrdinaryCredentialType(row.type) }]
      : []
  )
}

export async function leaveCredentialMembership(params: {
  userId: string
  credentialId: string
}): Promise<void> {
  const [membership] = await db
    .select()
    .from(credentialMember)
    .where(
      and(
        eq(credentialMember.credentialId, params.credentialId),
        eq(credentialMember.userId, params.userId)
      )
    )
    .limit(1)
  if (!membership) throw new OrchestrationError('not_found', 'Membership not found')
  if (membership.status !== 'active') return

  const revoked = await db.transaction(async (tx) => {
    if (membership.role === 'admin') {
      const activeAdmins = await tx
        .select({ id: credentialMember.id })
        .from(credentialMember)
        .where(
          and(
            eq(credentialMember.credentialId, params.credentialId),
            eq(credentialMember.role, 'admin'),
            eq(credentialMember.status, 'active')
          )
        )
        .for('update')
      if (activeAdmins.length <= 1) return false
    }
    await tx
      .update(credentialMember)
      .set({ status: 'revoked', updatedAt: new Date() })
      .where(eq(credentialMember.id, membership.id))
    return true
  })
  if (!revoked) {
    throw new OrchestrationError('validation', 'Cannot leave credential as the last active admin')
  }
}
