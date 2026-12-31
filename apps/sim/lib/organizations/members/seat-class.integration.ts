/**
 * Search-only members against real PostgreSQL.
 *
 * Failure modes covered:
 * - a Search-only join is refused by, or counted against, a full seat cap, or it creates a member
 *   workspace, takes over personal workspaces, or cancels the person's own Pro plan;
 * - a join and a switch to Platform both take the last seat;
 * - a switch to Search-only deletes work, leaves a grant that opens a workspace, ends the
 *   membership or a session, or takes over the Sim links they still use;
 * - the retired workspace expires while its member is still in the organization, before a queued
 *   restore runs, as they rejoin, or the day they leave, or does not come back with Platform access;
 * - workspace access granted at the moment of a switch survives it;
 * - a deleted workspace's report loses the date it was due once its member rejoins;
 * - leaving restarts the records of an earlier retirement along with the current one's;
 * - a switch that fails partway leaves some of their access gone;
 * - a directory reconcile gives a Search-only member back the access the switch took;
 * - a Search-only member becomes an admin or the owner, or is granted a workspace again: directly,
 *   by an older invitation, by a transfer, or by a workspace they share joining the organization;
 * - a Search-only member can record meetings, use organization secrets, or make a workspace there,
 *   or reaches a meeting through Search or a chat about it;
 * - a Search-only member's key is limited by their own plan in the organization, or by the
 *   organization's anywhere else.
 */
import type { Principal } from '@sim/auth/principal'
import { db, runOutsideTransactionContext } from '@sim/db'
import {
  apiKey,
  invitation,
  meeting,
  member,
  organization,
  outboxEvent,
  permissions,
  project,
  retiredWorkspaceItemOutcome,
  scimConnection,
  scimGroup,
  scimGroupMapping,
  scimGroupMember,
  scimUser,
  session,
  simLink,
  subscription,
  user,
  userStats,
  workflow,
  workspace,
} from '@sim/db/schema'
import { insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { resolveEffectiveWorkspacePermission } from '@sim/platform-authz/workspace'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
  isScimEnabled: true,
}))
/** Post-commit integrations of a join are outside this suite. */
vi.mock('@/lib/auth/session-policy', () => ({ applySessionPolicyToNewMember: vi.fn() }))
vi.mock('@/lib/posthog/server', () => ({ captureServerEvent: vi.fn() }))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  const isFeatureEnabled: typeof original.isFeatureEnabled = async (flag, context) =>
    flag === 'meetings' || original.isFeatureEnabled(flag, context)
  return { ...original, isFeatureEnabled }
})

import { hashApiKey } from '@/lib/api-key/crypto'
import { authenticateV2ApiKey } from '@/lib/api/server/routes/v2-api-key-auth'
import { getHighestPrioritySubscription } from '@/lib/billing/core/plan'
import {
  ensureUserInOrganizationTx,
  transferOrganizationOwnership,
  transferUserBetweenOrganizations,
} from '@/lib/billing/organizations/membership'
import { MEMBER_BILLING_RECONCILIATION_EVENT_TYPE } from '@/lib/billing/organizations/membership-reconciliation-event'
import { countMemberSeats } from '@/lib/billing/organizations/seat-usage'
import { validateSeatAvailability } from '@/lib/billing/validation/seat-management'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { gleanImportWiring } from '@/lib/glean/import/wiring'
import {
  acceptInvitation,
  getInvitationById,
  getInvitationJoinPreview,
  updateInvitation,
} from '@/lib/invitations/core'
import { createPendingInvitation } from '@/lib/invitations/send'
import { availableFirstParty } from '@/lib/knowledge/live/first-party'
import { holdMembership, loadMeetingReader } from '@/lib/meetings/access'
import { meetingOperations } from '@/lib/meetings/application/operations'
import { openMeetingChat } from '@/lib/meetings/chat'
import { isMeetingChatReadable } from '@/lib/meetings/chat-access'
import { readMeetingContent } from '@/lib/meetings/content'
import { organizationSecretOperations } from '@/lib/organization-secrets/application/operations'
import {
  removeOrganizationMember,
  updateOrganizationMember,
} from '@/lib/organizations/application/members'
import { organizationOperations } from '@/lib/organizations/application/operations'
import { assertCanHoldWorkspaceAccess } from '@/lib/organizations/members/seat-class'
import { SCIM_DEFERRED_PROJECTION_EVENT } from '@/lib/scim/projection/events'
import { ensureMemberWorkspace } from '@/lib/workspaces/member-workspaces/provision'
import { archiveExpiredRetiredWorkspaces } from '@/lib/workspaces/member-workspaces/retired'
import { attachOwnedWorkspacesToOrganization } from '@/lib/workspaces/organization-workspaces'
import {
  acquireWorkspaceMembershipLocks,
  setWorkspaceMembershipTx,
} from '@/lib/workspaces/permissions/membership-store'
import { getWorkspaceCreationPolicy } from '@/lib/workspaces/policy'
import { findRetiredWorkspaceSummary } from '@/lib/workspaces/retirement/report'
import { reconcileUsersProjection } from '@/ee/scim/lib/projection/reconcile-user'
import { buildOrderKey } from '@/ee/scim/lib/repository/users'

const DAY_MS = 86_400_000

/** Resolves, once called, when another connection is waiting on a lock `tx` holds. */
async function waitsOn(tx: DbTransaction): Promise<() => Promise<void>> {
  const [holder] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
  return () =>
    vi.waitFor(
      async () => {
        const [state] = await runOutsideTransactionContext(() =>
          db.execute<{ waiting: boolean }>(
            sql`SELECT EXISTS (SELECT 1 FROM pg_stat_activity WHERE ${holder.pid}::int = ANY(pg_blocking_pids(pid))) AS waiting`
          )
        )
        expect(state.waiting).toBe(true)
      },
      { timeout: 4_000, interval: 25 }
    )
}

describe('Search-only members in PostgreSQL', () => {
  let organizationId: string
  let ownerId: string
  let memberId: string
  let teamWorkspaceId: string
  const userIds: string[] = []
  const organizationIds: string[] = []

  async function insertUser(): Promise<string> {
    const id = generateId()
    const now = new Date()
    await db.insert(user).values({
      id,
      name: `Search ${id}`,
      email: `${id.toLowerCase()}@search-only.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(userStats).values({ id: generateId(), userId: id, billingBlocked: false })
    userIds.push(id)
    return id
  }

  const enterpriseSeats = (referenceId: string, seats: number) => ({
    seats,
    metadata: { plan: 'enterprise', referenceId, seats, monthlyPrice: 100 },
  })

  async function setSeats(seats: number) {
    await db
      .update(subscription)
      .set(enterpriseSeats(organizationId, seats))
      .where(eq(subscription.referenceId, organizationId))
  }

  /** An organization on Enterprise with this many seats, and its owner. */
  async function insertOrganization(seats: number) {
    const id = generateId()
    const userId = await insertUser()
    const now = new Date()
    await db.insert(organization).values({
      id,
      name: 'Search-only test',
      slug: id,
      memberWorkspacesEnabled: true,
      createdAt: now,
    })
    organizationIds.push(id)
    await db.insert(member).values({ id: generateId(), userId, organizationId: id, role: 'owner' })
    await db.insert(subscription).values({
      id: generateId(),
      plan: 'enterprise',
      referenceId: id,
      status: 'active',
      periodStart: now,
      periodEnd: new Date(now.getTime() + DAY_MS),
      ...enterpriseSeats(id, seats),
    })
    return { organizationId: id, ownerId: userId }
  }

  const owner = (): Principal => ({ kind: 'session', userId: ownerId, sessionId: generateId() })

  function change(input: { role?: 'admin' | 'member'; seatClass?: 'platform' | 'search' }) {
    return updateOrganizationMember.execute({
      principal: owner(),
      input: { organizationId, userId: memberId, ...input },
    })
  }

  function join(userId: string, seatClass: 'platform' | 'search') {
    return db.transaction((tx) =>
      ensureUserInOrganizationTx(tx, { userId, organizationId, role: 'member', seatClass })
    )
  }

  async function grant(userId: string, workspaceId: string, permissionType: 'admin' | 'write') {
    await db.insert(permissions).values({
      id: generateId(),
      userId,
      entityType: 'workspace',
      entityId: workspaceId,
      permissionType,
    })
  }

  function grantsOf(userId: string) {
    return db
      .select({ workspaceId: permissions.entityId })
      .from(permissions)
      .where(and(eq(permissions.userId, userId), eq(permissions.entityType, 'workspace')))
  }

  async function memberWorkspace() {
    const [row] = await db.select().from(workspace).where(eq(workspace.memberUserId, memberId))
    return row
  }

  /** Backdates the member workspace's retirement past the retention window. */
  async function expireMemberWorkspace() {
    await db
      .update(workspace)
      .set({ retiredAt: new Date(Date.now() - 120 * DAY_MS) })
      .where(eq(workspace.memberUserId, memberId))
  }

  beforeEach(async () => {
    ;({ organizationId, ownerId } = await insertOrganization(2))
    memberId = await insertUser()
    await db
      .insert(member)
      .values({ id: generateId(), userId: memberId, organizationId, role: 'member' })
    teamWorkspaceId = generateId()
    await insertWorkspaceFixture(db, {
      id: teamWorkspaceId,
      name: 'Team',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      workspaceMode: 'organization',
    })
    await grant(memberId, teamWorkspaceId, 'admin')
  })

  afterEach(async () => {
    const owned = await db
      .select({ id: workspace.id, projectId: workspace.projectId })
      .from(workspace)
      .where(
        or(inArray(workspace.organizationId, organizationIds), inArray(workspace.ownerId, userIds))
      )
    if (owned.length > 0) {
      await db.delete(workspace).where(
        inArray(
          workspace.id,
          owned.map((row) => row.id)
        )
      )
      await db.delete(project).where(
        inArray(
          project.id,
          owned.map((row) => row.projectId)
        )
      )
    }
    await db
      .delete(outboxEvent)
      .where(inArray(sql`${outboxEvent.payload}->>'organizationId'`, organizationIds))
    await db
      .delete(subscription)
      .where(inArray(subscription.referenceId, [...organizationIds, ...userIds]))
    await db.delete(organization).where(inArray(organization.id, organizationIds.splice(0)))
    await db.delete(user).where(inArray(user.id, userIds.splice(0)))
  })

  it('admits Search-only members past a full cap without counting them', async () => {
    const searcherId = await insertUser()
    expect(await join(searcherId, 'search')).toMatchObject({ success: true, alreadyMember: false })
    expect(await countMemberSeats(db, organizationId)).toBe(2)
    expect(await validateSeatAvailability(organizationId)).toMatchObject({ currentSeats: 2 })

    expect(await join(await insertUser(), 'platform')).toMatchObject({
      success: false,
      failureCode: 'no-seats-available',
    })
    expect(await ensureMemberWorkspace({ organizationId, userId: searcherId })).toBe('skipped')
  })

  it('leaves the plan and personal workspaces of someone invited as Search-only alone', async () => {
    const inviteeId = await insertUser()
    const email = `${inviteeId.toLowerCase()}@search-only.test`
    const personalWorkspaceId = generateId()
    await insertWorkspaceFixture(db, {
      id: personalWorkspaceId,
      name: 'Personal',
      ownerId: inviteeId,
      billedAccountUserId: inviteeId,
      organizationId: null,
      workspaceMode: 'personal',
    })
    const personalPlanId = generateId()
    await db.insert(subscription).values({
      id: personalPlanId,
      plan: 'pro',
      referenceId: inviteeId,
      status: 'active',
      stripeSubscriptionId: `sub_${generateId()}`,
      cancelAtPeriodEnd: false,
    })
    const invited = await createPendingInvitation({
      kind: 'organization',
      email,
      inviterId: ownerId,
      senderHoldsGrants: true,
      organizationId,
      role: 'member',
      seatClass: 'search',
      grants: [],
    })
    expect(await validateSeatAvailability(organizationId)).toMatchObject({ currentSeats: 2 })

    expect(
      await acceptInvitation({
        userId: inviteeId,
        userEmail: email,
        invitationId: invited.invitationId,
        token: invited.token,
        disclosedOutcome: 'will-join',
        disclosedWorkspaceIds: [],
      })
    ).toMatchObject({ success: true })

    const [joined] = await db
      .select({ seatClass: member.seatClass })
      .from(member)
      .where(eq(member.userId, inviteeId))
    expect(joined?.seatClass).toBe('search')
    const [personal] = await db
      .select({ organizationId: workspace.organizationId })
      .from(workspace)
      .where(eq(workspace.id, personalWorkspaceId))
    expect(personal?.organizationId).toBeNull()
    const [plan] = await db
      .select({ cancelAtPeriodEnd: subscription.cancelAtPeriodEnd })
      .from(subscription)
      .where(eq(subscription.id, personalPlanId))
    expect(plan?.cancelAtPeriodEnd).toBe(false)
    /** What they do outside the organization stays on their own plan. */
    expect((await getHighestPrioritySubscription(inviteeId))?.id).toBe(personalPlanId)
  })

  it('takes back access an outside collaborator held when they join as Search-only', async () => {
    const collaboratorId = await insertUser()
    await grant(collaboratorId, teamWorkspaceId, 'write')
    expect(await join(collaboratorId, 'search')).toMatchObject({ success: true })
    expect(await grantsOf(collaboratorId)).toEqual([])
  })

  it('gives the last seat to either a join or a switch, never both', async () => {
    await change({ seatClass: 'search' })
    const joinerId = await insertUser()
    const [joined, switched] = await Promise.allSettled([
      join(joinerId, 'platform'),
      change({ seatClass: 'platform' }),
    ])

    const admitted = [
      joined.status === 'fulfilled' && joined.value.success,
      switched.status === 'fulfilled',
    ].filter(Boolean)
    expect(admitted).toHaveLength(1)
    expect(await countMemberSeats(db, organizationId)).toBe(2)
  })

  it('takes back workspace access granted as the switch started', async () => {
    await db
      .delete(permissions)
      .where(and(eq(permissions.userId, memberId), eq(permissions.entityId, teamWorkspaceId)))
    let switched: ReturnType<typeof change> | undefined
    await db.transaction(async (tx) => {
      await assertCanHoldWorkspaceAccess(tx, teamWorkspaceId, memberId)
      await tx.insert(permissions).values({
        id: generateId(),
        userId: memberId,
        entityType: 'workspace',
        entityId: teamWorkspaceId,
        permissionType: 'read',
      })
      const waiting = await waitsOn(tx)
      switched = runOutsideTransactionContext(() => change({ seatClass: 'search' }))
      await waiting()
    })
    await switched
    expect(await grantsOf(memberId)).toEqual([])
    await expect(
      db.transaction((tx) => assertCanHoldWorkspaceAccess(tx, teamWorkspaceId, memberId))
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('ends workspace access on a switch without deleting work or ending the membership', async () => {
    expect(await ensureMemberWorkspace({ organizationId, userId: memberId })).toBe('created')
    const before = await memberWorkspace()
    const sharedWorkflowId = generateId()
    const now = new Date()
    await db.insert(workflow).values({
      id: sharedWorkflowId,
      workspaceId: teamWorkspaceId,
      userId: memberId,
      name: 'Shared',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
    const sessionId = generateId()
    await db.insert(session).values({
      id: sessionId,
      token: generateId(),
      userId: memberId,
      expiresAt: new Date(now.getTime() + DAY_MS),
      createdAt: now,
      updatedAt: now,
    })
    const linkId = generateId()
    await db.insert(simLink).values({
      id: linkId,
      organizationId,
      createdBy: memberId,
      name: linkId.toLowerCase(),
      normalizedName: linkId.toLowerCase(),
      url: 'https://example.com',
    })

    expect(await change({ seatClass: 'search' })).toMatchObject({ seatClassChanged: true })

    expect(await grantsOf(memberId)).toEqual([])
    expect(await countMemberSeats(db, organizationId)).toBe(1)
    const retired = await memberWorkspace()
    expect(retired).toMatchObject({ id: before.id, archivedAt: null })
    expect(retired.retiredAt).toBeInstanceOf(Date)
    const [shared] = await db
      .select({ userId: workflow.userId, archivedAt: workflow.archivedAt })
      .from(workflow)
      .where(eq(workflow.id, sharedWorkflowId))
    expect(shared).toEqual({ userId: ownerId, archivedAt: null })
    expect(await db.select().from(session).where(eq(session.id, sessionId))).toHaveLength(1)
    const [link] = await db
      .select({ createdBy: simLink.createdBy })
      .from(simLink)
      .where(eq(simLink.id, linkId))
    expect(link?.createdBy).toBe(memberId)

    /** A grant written by an older release opens nothing. */
    await grant(memberId, teamWorkspaceId, 'admin')
    expect(
      await resolveEffectiveWorkspacePermission(memberId, teamWorkspaceId, organizationId)
    ).toBeNull()

    /** Kept past the retention window while its member is still here, and theirs again after. */
    await expireMemberWorkspace()
    await archiveExpiredRetiredWorkspaces()
    expect((await memberWorkspace()).archivedAt).toBeNull()

    await change({ seatClass: 'platform' })
    /** The restore is queued, and the workspace is still long past its retention window. */
    await archiveExpiredRetiredWorkspaces()
    expect((await memberWorkspace()).archivedAt).toBeNull()
    expect(await ensureMemberWorkspace({ organizationId, userId: memberId })).toBe('restored')
    expect(await memberWorkspace()).toMatchObject({
      id: before.id,
      ownerId: memberId,
      retiredAt: null,
    })
  })

  it('starts the retention of a kept workspace when its Search-only member leaves', async () => {
    await ensureMemberWorkspace({ organizationId, userId: memberId })
    await change({ seatClass: 'search' })
    await expireMemberWorkspace()
    await removeOrganizationMember.execute({
      principal: owner(),
      input: { organizationId, userId: memberId },
    })
    await archiveExpiredRetiredWorkspaces()
    expect((await memberWorkspace()).archivedAt).toBeNull()
  })

  it('still reports when a deleted workspace was due once its member rejoins', async () => {
    await ensureMemberWorkspace({ organizationId, userId: memberId })
    await removeOrganizationMember.execute({
      principal: owner(),
      input: { organizationId, userId: memberId },
    })
    await expireMemberWorkspace()
    await archiveExpiredRetiredWorkspaces()
    const { id } = await memberWorkspace()
    const before = await findRetiredWorkspaceSummary(organizationId, id)
    expect(before.deletedAt).not.toBeNull()
    await db.transaction((tx) =>
      ensureUserInOrganizationTx(tx, { userId: memberId, organizationId, role: 'member' })
    )
    expect(await findRetiredWorkspaceSummary(organizationId, id)).toEqual(before)
  })

  it('keeps an expired workspace whose member rejoins while the sweep is deleting it', async () => {
    await ensureMemberWorkspace({ organizationId, userId: memberId })
    await removeOrganizationMember.execute({
      principal: owner(),
      input: { organizationId, userId: memberId },
    })
    await expireMemberWorkspace()

    let sweep: ReturnType<typeof archiveExpiredRetiredWorkspaces> | undefined
    await db.transaction(async (tx) => {
      await ensureUserInOrganizationTx(tx, {
        userId: memberId,
        organizationId,
        role: 'member',
        seatClass: 'search',
      })
      const waiting = await waitsOn(tx)
      /** It picks the workspace before the join is visible, then waits for the person's lock. */
      sweep = runOutsideTransactionContext(() => archiveExpiredRetiredWorkspaces())
      await waiting()
    })
    expect(await sweep).toMatchObject({ failed: 0 })
    expect((await memberWorkspace()).archivedAt).toBeNull()
  })

  it('restarts only the current retirement when a Search-only member leaves', async () => {
    const retire = async () => {
      await change({ seatClass: 'search' })
      const { id, retiredAt } = await memberWorkspace()
      if (!retiredAt) throw new Error('Expected the member workspace to be retired')
      /** The same workflow, moved out in both retirements after being taken back in between. */
      await db.insert(retiredWorkspaceItemOutcome).values({
        id: generateId(),
        organizationId,
        sourceWorkspaceId: id,
        retiredAt,
        itemKind: 'workflow',
        itemId: 'moved-workflow',
        itemName: 'Moved',
        itemCreatedAt: retiredAt,
        itemUsage: 'not_tracked',
        details: {},
        outcome: 'moved',
        targetWorkspaceId: teamWorkspaceId,
        actorKind: 'user',
        actorId: ownerId,
      })
      return retiredAt
    }
    await ensureMemberWorkspace({ organizationId, userId: memberId })
    const earlier = await retire()
    await change({ seatClass: 'platform' })
    await ensureMemberWorkspace({ organizationId, userId: memberId })
    const current = await retire()

    await removeOrganizationMember.execute({
      principal: owner(),
      input: { organizationId, userId: memberId },
    })
    const { id, retiredAt } = await memberWorkspace()
    expect(retiredAt?.getTime()).toBeGreaterThan(current.getTime())
    const records = await db
      .select({ retiredAt: retiredWorkspaceItemOutcome.retiredAt })
      .from(retiredWorkspaceItemOutcome)
      .where(eq(retiredWorkspaceItemOutcome.sourceWorkspaceId, id))
      .orderBy(retiredWorkspaceItemOutcome.retiredAt)
    expect(records).toEqual([{ retiredAt: earlier }, { retiredAt }])
  })

  it('leaves everything as it was when a switch fails partway', async () => {
    await ensureMemberWorkspace({ organizationId, userId: memberId })
    const before = { grants: await grantsOf(memberId), workspace: await memberWorkspace() }
    /** Refuses the last write of the switch, after the handoff, the retirement and the grants. */
    const constraint = sql.identifier(`seat-switch-failure-${memberId}`)
    await db.execute(
      sql`ALTER TABLE ${outboxEvent} ADD CONSTRAINT ${constraint} CHECK (event_type <> ${sql.raw(`'${MEMBER_BILLING_RECONCILIATION_EVENT_TYPE}'`)}) NOT VALID`
    )
    try {
      await expect(change({ seatClass: 'search' })).rejects.toMatchObject({
        cause: { code: '23514' },
      })
    } finally {
      await db.execute(sql`ALTER TABLE ${outboxEvent} DROP CONSTRAINT ${constraint}`)
    }
    expect({ grants: await grantsOf(memberId), workspace: await memberWorkspace() }).toEqual(before)
    expect(await countMemberSeats(db, organizationId)).toBe(2)
  })

  it('refuses an older invitation to a workspace until the member has Platform access', async () => {
    await change({ seatClass: 'search' })
    const email = `${memberId.toLowerCase()}@search-only.test`
    const invited = await createPendingInvitation({
      kind: 'workspace',
      email,
      inviterId: ownerId,
      senderHoldsGrants: true,
      organizationId,
      role: 'member',
      grants: [{ workspaceId: teamWorkspaceId, permission: 'read' }],
    })
    const accept = () =>
      acceptInvitation({
        userId: memberId,
        userEmail: email,
        invitationId: invited.invitationId,
        token: invited.token,
      })
    const pending = await getInvitationById(invited.invitationId)
    if (!pending) throw new Error('Expected the invitation')
    expect(await getInvitationJoinPreview(memberId, pending)).toMatchObject({
      outcome: 'blocked',
      blockedReason: 'search-only-member',
    })
    expect(await accept()).toEqual({ success: false, kind: 'search-only-member' })
    expect(await grantsOf(memberId)).toEqual([])
    expect((await getInvitationById(invited.invitationId))?.status).toBe('pending')

    await change({ seatClass: 'platform' })
    expect(await accept()).toMatchObject({ success: true })
    expect(await grantsOf(memberId)).toEqual([{ workspaceId: teamWorkspaceId }])
  })

  it('refuses to make a Search-only invitation an admin one', async () => {
    const invited = await createPendingInvitation({
      kind: 'organization',
      email: `${generateId().toLowerCase()}@search-only.test`,
      inviterId: ownerId,
      senderHoldsGrants: true,
      organizationId,
      role: 'member',
      seatClass: 'search',
      grants: [],
    })
    expect(
      await updateInvitation({
        actorId: ownerId,
        invitationId: invited.invitationId,
        role: 'admin',
      })
    ).toEqual({ success: false, kind: 'search-only-role' })
  })

  it('takes back a shared workspace that joins the organization', async () => {
    await change({ seatClass: 'search' })
    const sharedWorkspaceId = generateId()
    await insertWorkspaceFixture(db, {
      id: sharedWorkspaceId,
      name: 'Shared',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId: null,
      workspaceMode: 'grandfathered_shared',
    })
    await grant(memberId, sharedWorkspaceId, 'write')

    const attached = await attachOwnedWorkspacesToOrganization({
      ownerUserId: ownerId,
      organizationId,
      externalMemberPolicy: 'keep-external',
    })
    expect(attached.attachedWorkspaceIds).toEqual([sharedWorkspaceId])
    expect(await grantsOf(memberId)).toEqual([])
  })

  it('moves a Search-only member to a full organization as one, and as an admin only with a seat', async () => {
    await change({ seatClass: 'search' })
    const destination = await insertOrganization(1)
    const move = (role: 'admin' | 'member') =>
      transferUserBetweenOrganizations({
        userId: memberId,
        sourceOrganizationId: organizationId,
        destinationOrganizationId: destination.organizationId,
        role,
      })
    const read = () =>
      db
        .select({ organizationId: member.organizationId, seatClass: member.seatClass })
        .from(member)
        .where(eq(member.userId, memberId))

    expect(await move('admin')).toMatchObject({ success: false })
    expect(await read()).toEqual([{ organizationId, seatClass: 'search' }])
    expect(await move('member')).toMatchObject({ success: true })
    expect(await read()).toEqual([
      { organizationId: destination.organizationId, seatClass: 'search' },
    ])
    expect(await countMemberSeats(db, destination.organizationId)).toBe(1)
  })

  it('takes a member’s meetings out of Search and closes their chats about them', async () => {
    const meetingId = generateId()
    const now = new Date()
    await db.insert(meeting).values({
      id: meetingId,
      ownerUserId: memberId,
      organizationId,
      title: 'Roadmap',
      timeZone: 'UTC',
      recorderDeviceId: generateId(),
      sttModel: 'test',
      status: 'ready',
      startedAt: now,
      endedAt: now,
      endedBy: 'owner',
      lastHeartbeatAt: now,
    })
    const actor = { userId: memberId, organizationId }
    const searcher: Principal = { kind: 'session', userId: memberId, sessionId: generateId() }
    const sources = (seatClass: 'platform' | 'search') =>
      availableFirstParty({ principal: searcher, owner: { organizationId }, seatClass })
    const read = async () => readMeetingContent(await loadMeetingReader(actor), meetingId)
    const chatId = await openMeetingChat(actor, meetingId)
    const importsMeetings = async () =>
      gleanImportWiring.kinds
        .find(({ kind }) => kind === 'meeting')
        ?.isAvailable(organizationId, memberId)
    expect(await read()).toMatchObject({ id: meetingId })
    expect(await isMeetingChatReadable(actor, chatId)).toBe(true)
    expect(await sources('platform')).toEqual(['sim_meetings'])
    expect(await importsMeetings()).toBe(true)

    await change({ seatClass: 'search' })
    await expect(read()).rejects.toBeInstanceOf(OrchestrationError)
    expect(await isMeetingChatReadable(actor, chatId)).toBe(false)
    expect(await sources('search')).toEqual([])
    expect(await importsMeetings()).toBe(false)
    /** A recording rechecks the seat under the membership lock it holds while it starts. */
    await expect(db.transaction((tx) => holdMembership(tx, actor))).rejects.toMatchObject({
      detailCode: 'PLATFORM_SEAT_REQUIRED',
    })
  })

  it('limits a Search-only member’s key by the organization’s plan there and nowhere else', async () => {
    await change({ seatClass: 'search' })
    const key = `sk-sim-${generateId()}`
    await db.insert(apiKey).values({
      id: generateId(),
      userId: memberId,
      name: 'Search-only key',
      key,
      keyHash: hashApiKey(key),
      type: 'personal',
      access: 'read',
    })
    const planIn = async (id?: string) =>
      (await authenticateV2ApiKey({ apiKey: key, bearer: null }, {}, id)).rateLimitSubscription
    expect(await planIn(organizationId)).toEqual({
      plan: 'enterprise',
      referenceId: organizationId,
    })
    expect(await planIn()).toBeNull()
    const other = await insertOrganization(1)
    expect(await planIn(other.organizationId)).toBeNull()
  })

  it('refuses a switch to Platform when every seat is taken', async () => {
    await change({ seatClass: 'search' })
    await setSeats(1)
    await expect(change({ seatClass: 'platform' })).rejects.toMatchObject({
      code: 'conflict',
      message: 'No available organization seats',
    })
    expect(await countMemberSeats(db, organizationId)).toBe(1)
  })

  it('never makes a Search-only member an admin or the owner, or lets one keep a workspace', async () => {
    await change({ seatClass: 'search' })
    await expect(change({ role: 'admin' })).rejects.toMatchObject({ code: 'conflict' })
    expect(
      await transferOrganizationOwnership({
        organizationId,
        currentOwnerUserId: ownerId,
        newOwnerUserId: memberId,
      })
    ).toMatchObject({ success: false })
    await expect(
      db.transaction(async (tx) => {
        const locks = await acquireWorkspaceMembershipLocks(tx, {
          workspaceId: teamWorkspaceId,
          organizationId,
          userId: memberId,
        })
        return setWorkspaceMembershipTx(tx, locks, {
          workspaceId: teamWorkspaceId,
          organizationId,
          userId: memberId,
          role: 'read',
          mode: 'set',
          actor: { kind: 'user', userId: ownerId },
          audit: { operation: organizationOperations.updateMember, principal: owner() },
        })
      })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await grantsOf(memberId)).toEqual([])
  })

  it('demotes an admin made Search-only, and seats a Search-only member made an admin', async () => {
    await change({ role: 'admin' })
    await expect(change({ seatClass: 'search' })).rejects.toMatchObject({ code: 'conflict' })
    const read = async () =>
      (
        await db
          .select({ role: member.role, seatClass: member.seatClass })
          .from(member)
          .where(eq(member.userId, memberId))
      )[0]

    await change({ role: 'member', seatClass: 'search' })
    expect(await read()).toEqual({ role: 'member', seatClass: 'search' })
    await change({ role: 'admin', seatClass: 'platform' })
    expect(await read()).toEqual({ role: 'admin', seatClass: 'platform' })
  })

  it('keeps a directory from giving a Search-only member workspace access until they switch back', async () => {
    const connectionId = generateId()
    await db
      .insert(scimConnection)
      .values({ id: connectionId, organizationId, status: 'active', settings: {} })
    const groupId = generateId()
    const now = new Date()
    await db.insert(scimGroup).values({
      id: groupId,
      connectionId,
      displayName: 'Mapped',
      displayNameKey: 'mapped',
      orderKey: buildOrderKey(now, groupId),
    })
    const scimUserId = generateId()
    const email = `${memberId.toLowerCase()}@search-only.test`
    await db.insert(scimUser).values({
      id: scimUserId,
      connectionId,
      userId: memberId,
      userName: email,
      active: true,
      attributes: {
        userName: email,
        active: true,
        name: { formatted: 'Search' },
        emails: [{ value: email, primary: true }],
      },
      orderKey: buildOrderKey(now, scimUserId),
    })
    await db.insert(scimGroupMember).values({ id: generateId(), groupId, scimUserId })
    await db.insert(scimGroupMapping).values([
      {
        id: generateId(),
        groupId,
        targetKind: 'workspace',
        workspaceId: teamWorkspaceId,
        permissionType: 'write',
      },
      { id: generateId(), groupId, targetKind: 'org_role', role: 'admin' },
    ])
    const reconcile = () =>
      db.transaction((tx) =>
        reconcileUsersProjection(tx, { connectionId, organizationId, scimUserIds: [scimUserId] })
      )

    await change({ seatClass: 'search' })
    await reconcile()
    expect(await grantsOf(memberId)).toEqual([])

    await change({ seatClass: 'platform' })
    const queued = await db
      .select({ payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.eventType, SCIM_DEFERRED_PROJECTION_EVENT),
          sql`${outboxEvent.payload}->>'organizationId' = ${organizationId}`
        )
      )
    expect(queued).toMatchObject([{ payload: { connectionId, scimUserIds: [scimUserId] } }])
    await reconcile()
    expect(await grantsOf(memberId)).toEqual([{ workspaceId: teamWorkspaceId }])
  })

  it('refuses the rest of the platform to a Search-only member, and nothing of Search', async () => {
    await change({ seatClass: 'search' })
    const searcher: Principal = { kind: 'session', userId: memberId, sessionId: generateId() }
    for (const operation of [meetingOperations.list, organizationSecretOperations.read]) {
      await expect(
        authorizeOrganizationOperation(searcher, operation, { organizationId })
      ).rejects.toMatchObject({ detailCode: 'PLATFORM_SEAT_REQUIRED' })
    }
    await expect(
      authorizeOrganizationOperation(searcher, organizationOperations.read, { organizationId })
    ).resolves.toMatchObject({ role: 'member', seatClass: 'search' })

    expect(
      await getWorkspaceCreationPolicy({
        userId: memberId,
        grants: true,
        activeOrganizationId: organizationId,
        pinOrganization: true,
      })
    ).toMatchObject({ canCreate: false })
    expect(
      await getWorkspaceCreationPolicy({
        userId: memberId,
        grants: true,
        activeOrganizationId: organizationId,
      })
    ).toMatchObject({ canCreate: true, organizationId: null })
  })

  it('cancels an invitation to a workspace that was still waiting for them', async () => {
    const email = `${memberId.toLowerCase()}@search-only.test`
    const pending = await createPendingInvitation({
      kind: 'workspace',
      email,
      inviterId: ownerId,
      senderHoldsGrants: true,
      organizationId,
      role: 'member',
      grants: [{ workspaceId: teamWorkspaceId, permission: 'read' }],
    })
    await change({ seatClass: 'search' })
    const [row] = await db
      .select({ status: invitation.status })
      .from(invitation)
      .where(eq(invitation.id, pending.invitationId))
    expect(row?.status).toBe('cancelled')
  })
})
