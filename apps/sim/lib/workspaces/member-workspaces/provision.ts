import { db } from '@sim/db'
import { member, organization, user, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage, getPostgresConstraintName, getPostgresErrorCode } from '@sim/utils/errors'
import { and, eq, gt, isNull, notExists, type SQL } from 'drizzle-orm'
import { isOrganizationFeatureEntitled } from '@/lib/billing/core/subscription'
import { memberUsesSeat } from '@/lib/billing/organizations/seat-usage'
import { standInPerson } from '@/lib/permission-groups/governed-subject'
import {
  createWorkspaceInTransaction,
  defaultWorkspaceName,
  emitWorkspaceCreatedPlatformEvent,
  WORKSPACE_USER_FK_CONSTRAINTS,
} from '@/lib/workspaces/create'
import { restoreMemberWorkspace } from '@/lib/workspaces/member-workspaces/retired'
import { WORKSPACE_MODE, WorkspaceCreationContextChangedError } from '@/lib/workspaces/policy'

const logger = createLogger('MemberWorkspaces')

const MEMBER_WORKSPACE_UNIQUE_INDEX = 'workspace_member_user_unique'

interface MissingMemberWorkspace {
  organizationId: string
  userId: string
  userName: string
}

/**
 * `restored` gave a returning member back their retired workspace; `created` made a new one;
 * `exists` means they already have one, or lost a race to another creation; `skipped` means none
 * applies: the person is not a member or is Search-only, or the organization has member workspaces
 * off or is no longer on Enterprise.
 */
type MemberWorkspaceOutcome = 'restored' | 'created' | 'exists' | 'skipped'

/**
 * Members with a seat, in organizations with member workspaces on, who have no live member
 * workspace yet, in `userId` order. The anti-join is answered by the partial unique index.
 */
function membersMissingMemberWorkspace(where: SQL | undefined) {
  return db
    .select({ organizationId: member.organizationId, userId: member.userId, userName: user.name })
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
        where,
        memberUsesSeat,
        notExists(
          db
            .select({ id: workspace.id })
            .from(workspace)
            .where(
              and(
                eq(workspace.organizationId, member.organizationId),
                eq(workspace.memberUserId, member.userId),
                isNull(workspace.archivedAt)
              )
            )
        )
      )
    )
    .orderBy(member.userId)
}

/** A page of an organization's members still missing their member workspace, for the backfill. */
export function listMembersMissingMemberWorkspace(
  organizationId: string,
  afterUserId: string | undefined,
  limit: number
): Promise<MissingMemberWorkspace[]> {
  return membersMissingMemberWorkspace(
    and(
      eq(member.organizationId, organizationId),
      afterUserId ? gt(member.userId, afterUserId) : undefined
    )
  ).limit(limit)
}

/**
 * Enterprise only, as turning the setting on is. Checked before the creation transaction, whose
 * locks every invitation and join of the organization waits on, so a lapsed or downgraded plan
 * never takes them only to roll back.
 */
export function isMemberWorkspaceOrganizationEntitled(organizationId: string): Promise<boolean> {
  /** A failed read throws so the queued creation retries instead of finishing without one. */
  return isOrganizationFeatureEntitled(organizationId, true, db, { onError: 'throw' })
}

/**
 * Creates one member workspace. The caller has checked the organization is entitled; the creation
 * lock rechecks membership, the plan and the setting.
 */
export async function createMemberWorkspace({
  organizationId,
  userId,
  userName,
}: MissingMemberWorkspace): Promise<MemberWorkspaceOutcome> {
  const name = defaultWorkspaceName(userName)
  let workspaceId: string
  try {
    workspaceId = await db.transaction(async (tx) => {
      const created = await createWorkspaceInTransaction(tx, {
        subject: standInPerson(userId),
        observedOrganizationId: organizationId,
        organizationId,
        name,
        workspaceMode: WORKSPACE_MODE.ORGANIZATION,
        /** Replaced by the organization owner under the creation lock. */
        billedAccountUserId: userId,
        /** The organization's setting authorizes this, not the `workspace.create` capability. */
        governingPermissionGroupOrganizationId: null,
        organizationGrant: { kind: 'member' },
      })
      return created.id
    })
  } catch (error) {
    const code = getPostgresErrorCode(error)
    const constraint = getPostgresConstraintName(error) ?? ''
    if (code === '23505' && constraint === MEMBER_WORKSPACE_UNIQUE_INDEX) return 'exists'
    if (code === '23503' && WORKSPACE_USER_FK_CONSTRAINTS.has(constraint)) return 'skipped'
    /** The person left, the setting was turned off, or the plan lapsed since the lookup. */
    if (error instanceof WorkspaceCreationContextChangedError) return 'skipped'
    throw error
  }

  logger.info('Created member workspace', { organizationId, userId, workspaceId })
  emitWorkspaceCreatedPlatformEvent({ workspaceId, userId, name })
  return 'created'
}

/**
 * Gives a member their member workspace unless they have one: restores the one they left behind
 * if it is retired, whatever the setting, and otherwise creates one while the setting is on. Safe
 * to repeat and to race.
 */
export async function ensureMemberWorkspace({
  organizationId,
  userId,
}: {
  organizationId: string
  userId: string
}): Promise<MemberWorkspaceOutcome> {
  if (await restoreMemberWorkspace({ organizationId, userId })) return 'restored'
  const [target] = await membersMissingMemberWorkspace(
    and(eq(member.organizationId, organizationId), eq(member.userId, userId))
  ).limit(1)
  if (target) {
    if (!(await isMemberWorkspaceOrganizationEntitled(organizationId))) return 'skipped'
    return createMemberWorkspace(target)
  }
  /** Nobody is missing one: either the member already has it, or none applies to them. */
  const [existing] = await db
    .select({ id: workspace.id })
    .from(workspace)
    .where(
      and(
        eq(workspace.organizationId, organizationId),
        eq(workspace.memberUserId, userId),
        isNull(workspace.archivedAt)
      )
    )
    .limit(1)
  return existing ? 'exists' : 'skipped'
}

/**
 * Creates the viewer's member workspace when their workspace list is empty and the join's queued
 * creation has not run yet, so nobody lands on an empty list. Returns whether the viewer has a
 * member workspace now, or one is still on its way because this creation failed, so the caller
 * re-lists instead of creating an ordinary workspace. `false` when none applies: the setting is
 * off, or the organization's plan no longer allows them, and the caller's own policy decides.
 */
export async function ensureViewerMemberWorkspace(userId: string): Promise<boolean> {
  const [membership] = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .innerJoin(
      organization,
      and(
        eq(organization.id, member.organizationId),
        eq(organization.memberWorkspacesEnabled, true)
      )
    )
    .where(and(eq(member.userId, userId), memberUsesSeat))
    .limit(1)
  if (!membership) return false
  try {
    return (
      (await ensureMemberWorkspace({ organizationId: membership.organizationId, userId })) !==
      'skipped'
    )
  } catch (error) {
    /** The join's queued creation or the next load retries; this load re-lists without it. */
    logger.warn('Could not create the viewer member workspace on load', {
      userId,
      error: getErrorMessage(error),
    })
    return true
  }
}
