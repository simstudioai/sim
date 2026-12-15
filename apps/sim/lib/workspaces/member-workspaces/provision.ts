import { db } from '@sim/db'
import { member, organization, user, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getPostgresConstraintName, getPostgresErrorCode } from '@sim/utils/errors'
import { and, eq, isNull, notExists } from 'drizzle-orm'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import {
  createWorkspaceInTransaction,
  defaultWorkspaceName,
  emitWorkspaceCreatedPlatformEvent,
  WORKSPACE_USER_FK_CONSTRAINTS,
} from '@/lib/workspaces/create'
import { WORKSPACE_MODE, WorkspaceCreationContextChangedError } from '@/lib/workspaces/policy'

const logger = createLogger('MemberWorkspaces')

const MEMBER_WORKSPACE_UNIQUE_INDEX = 'workspace_member_user_unique'

interface MemberWorkspaceSubject {
  organizationId: string
  userId: string
}

/**
 * `created` made it now; `exists` found one already; `not-applicable` means the person is not a
 * member, or the organization has member workspaces off or is no longer on Enterprise.
 */
type MemberWorkspaceOutcome = 'created' | 'exists' | 'not-applicable'

/** A live member workspace of this member in this organization (an id, or a column to correlate on). */
function liveMemberWorkspace({
  organizationId,
  userId,
}: {
  organizationId: string | typeof member.organizationId
  userId: string
}) {
  return db
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.memberUserId, userId),
        isNull(workspace.archivedAt)
      )
    )
}

async function createMemberWorkspace(
  { organizationId, userId }: MemberWorkspaceSubject,
  userName: string
): Promise<MemberWorkspaceOutcome> {
  /**
   * Enterprise only, as turning the setting on is. Checked before the creation transaction,
   * whose locks every invitation and join of the organization waits on, so a lapsed or downgraded
   * plan never takes them only to roll back.
   */
  if (!(await isOrganizationFeatureEntitled(organizationId, true))) {
    return 'not-applicable'
  }
  const name = defaultWorkspaceName(userName)
  let workspaceId: string
  try {
    workspaceId = await db.transaction(async (tx) => {
      const created = await createWorkspaceInTransaction(tx, {
        userId,
        observedOrganizationId: organizationId,
        organizationId,
        name,
        workspaceMode: WORKSPACE_MODE.ORGANIZATION,
        /** Replaced by the organization owner under the creation lock. */
        billedAccountUserId: userId,
        /** The organization's setting authorizes this, not the `workspace.create` capability. */
        governingPermissionGroupOrganizationId: null,
        memberWorkspace: true,
      })
      return created.id
    })
  } catch (error) {
    const code = getPostgresErrorCode(error)
    const constraint = getPostgresConstraintName(error) ?? ''
    if (code === '23505' && constraint === MEMBER_WORKSPACE_UNIQUE_INDEX) return 'exists'
    if (code === '23503' && WORKSPACE_USER_FK_CONSTRAINTS.has(constraint)) return 'not-applicable'
    /** The person left, or the organization's plan lapsed, since the lookup. */
    if (error instanceof WorkspaceCreationContextChangedError) return 'not-applicable'
    throw error
  }

  logger.info('Created member workspace', { organizationId, userId, workspaceId })
  emitWorkspaceCreatedPlatformEvent({ workspaceId, userId, name })
  return 'created'
}

/**
 * Gives a member of an organization with member workspaces on their member workspace, unless
 * they already have one. Safe to repeat and to race: the unique index admits one live member
 * workspace per member, and a lost race reports `exists`.
 */
export async function ensureMemberWorkspace(
  subject: MemberWorkspaceSubject
): Promise<MemberWorkspaceOutcome> {
  const [target] = await db
    .select({ userName: user.name, enabled: organization.memberWorkspacesEnabled })
    .from(member)
    .innerJoin(organization, eq(organization.id, member.organizationId))
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(eq(member.organizationId, subject.organizationId), eq(member.userId, subject.userId))
    )
    .limit(1)
  if (!target?.enabled) return 'not-applicable'
  const [existing] = await liveMemberWorkspace(subject).limit(1)
  if (existing) return 'exists'
  return createMemberWorkspace(subject, target.userName)
}

/**
 * Creates the viewer's member workspace when their workspace list is empty and the join's queued
 * creation has not run yet, so nobody lands on an empty list. Returns whether it created one.
 */
export async function ensureViewerMemberWorkspace(userId: string): Promise<boolean> {
  const [target] = await db
    .select({ organizationId: member.organizationId, userName: user.name })
    .from(member)
    .innerJoin(
      organization,
      and(
        eq(organization.id, member.organizationId),
        eq(organization.memberWorkspacesEnabled, true)
      )
    )
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.userId, userId),
        notExists(liveMemberWorkspace({ organizationId: member.organizationId, userId }))
      )
    )
    .limit(1)
  if (!target) return false
  const outcome = await createMemberWorkspace(
    { organizationId: target.organizationId, userId },
    target.userName
  )
  return outcome !== 'not-applicable'
}
