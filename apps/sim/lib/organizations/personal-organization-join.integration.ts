/**
 * Joining a team never fails over what a personal organization holds, against real PostgreSQL.
 * Retiring the personal organization refuses the join if anything would cascade away with it, so
 * every organization-scoped table must be moved, keyed, dropped as meaningless, or refused on a
 * personal organization in the first place. Failure modes: a row in an unclassified table (a Search
 * MCP activity log, an access-request opt-out, a pending workspace invitation, an external
 * directory mirror) locking its owner out of every team; and team-only configuration (BYOK keys,
 * per-member usage limits, Generic Secrets) being writable on a personal organization, where it
 * would do the same.
 */
import { db } from '@sim/db'
import {
  auditLog,
  copilotChats,
  invitation,
  knowledgeExternalDirectory,
  member,
  organization,
  organizationAccessRequestSettings,
  organizationBYOKKeys,
  organizationSearchMcpInvocation,
  organizationSecretSource,
  outboxEvent,
  project,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { backendPid, waitForBackendBlockedBy } from '@sim/db/testing/lock-waits'
import { deleteOutboxEventsNaming } from '@sim/db/testing/outbox-fixtures'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, describe, expect, it } from 'vitest'
import { issueEnterpriseProvisioning } from '@/lib/billing/enterprise-provisioning'
import {
  createOrganizationWithOwner,
  OrganizationOwnerAlreadyInTeamError,
} from '@/lib/billing/organizations/create-organization'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/identity-lock'
import { setOrgMemberUsageLimit } from '@/lib/billing/organizations/member-limits'
import {
  ensureUserInOrganization,
  ensureUserInOrganizationTx,
} from '@/lib/billing/organizations/membership'
import { tryAcquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbTransaction } from '@/lib/db/types'
import { acquireInvitationMutationLocks } from '@/lib/invitations/locks'
import { personalOrganizationAuditOutboxHandlers } from '@/lib/organizations/lifecycle-audit'
import { PERSONAL_ORGANIZATION_AUDIT_EVENT } from '@/lib/organizations/lifecycle-audit-event'
import { ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE } from '@/lib/organizations/membership-read'
import {
  findCascadingOrganizationContentTx,
  lockPersonalOrganizationForConversionTx,
} from '@/lib/organizations/personal'
import { createPersonalOrganization } from '@/lib/organizations/provision-personal'
import { createDefaultPersonalWorkspaceInTransaction } from '@/lib/workspaces/create'

const userIds: string[] = []

/** `db:push` never installs the migration-only triggers that refuse team-only rows. */
const [{ migrated }] = await db.execute<{ migrated: boolean }>(sql`
  SELECT EXISTS (
    SELECT 1 FROM pg_trigger WHERE tgname = 'organization_byok_keys_team_only'
  ) AS migrated
`)

async function createUser(): Promise<string> {
  const id = `join-user-${generateId()}`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Join Test',
    email: `${id}@join.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(userStats).values({ id: generateId(), userId: id, storageUsedBytes: 0 })
  userIds.push(id)
  return id
}

async function personalOrganizationOf(userId: string): Promise<string> {
  const organizationId = await createPersonalOrganization(userId)
  if (!organizationId) throw new Error('expected a personal organization')
  return organizationId
}

async function team(ownerId: string): Promise<string> {
  const { organizationId } = await createOrganizationWithOwner({
    actor: { type: 'system', name: 'Test' },
    ownerUserId: ownerId,
    name: 'Team',
    slug: `team-${generateId()}`.toLowerCase(),
  })
  return organizationId
}

async function postgresErrorCode(write: Promise<unknown>): Promise<string | undefined> {
  try {
    await write
  } catch (error) {
    return getPostgresErrorCode(error)
  }
  return undefined
}

afterAll(async () => {
  if (userIds.length === 0) return
  /** A join creates a personal workspace (and its Project) for a joiner with chats but none. */
  const workspaces = await db
    .select({ id: workspace.id, projectId: workspace.projectId })
    .from(workspace)
    .where(inArray(workspace.ownerId, userIds))
  if (workspaces.length > 0) {
    await db.delete(workspace).where(
      inArray(
        workspace.id,
        workspaces.map((row) => row.id)
      )
    )
    await db.delete(project).where(
      inArray(
        project.id,
        workspaces.flatMap((row) => (row.projectId ? [row.projectId] : []))
      )
    )
  }
  const organizations = await db
    .select({ id: member.organizationId })
    .from(member)
    .where(inArray(member.userId, userIds))
  await deleteOutboxEventsNaming(db, [...userIds, ...organizations.map((row) => row.id)])
  if (organizations.length > 0) {
    await db.delete(organization).where(
      inArray(
        organization.id,
        organizations.map((row) => row.id)
      )
    )
  }
  await db.delete(user).where(inArray(user.id, userIds))
})

describe('joining a team from a personal organization', () => {
  it('takes along or drops every row its personal organization held, and joins', async () => {
    const teamOwnerId = await createUser()
    const joinerId = await createUser()
    const teamId = await team(teamOwnerId)
    const personalId = await personalOrganizationOf(joinerId)
    await db.insert(organizationSearchMcpInvocation).values({
      id: generateId(),
      organizationId: personalId,
      userId: joinerId,
      authKind: 'personal_api_key',
      toolName: 'search',
      outcome: 'success',
      durationMs: 12,
    })
    await db
      .insert(organizationAccessRequestSettings)
      .values({ organizationId: personalId, allowRequests: false })
    const workspaceInvitationId = generateId()
    await db.insert(invitation).values({
      id: workspaceInvitationId,
      kind: 'workspace',
      email: 'guest@join.test',
      inviterId: joinerId,
      organizationId: personalId,
      role: 'member',
      token: generateId(),
      expiresAt: new Date(Date.now() + 86_400_000),
    })
    await db.insert(knowledgeExternalDirectory).values({
      organizationId: personalId,
      providerId: 'google-drive',
      tenantId: `tenant-${generateId()}`,
    })

    const joined = await ensureUserInOrganization({
      actor: { type: 'system', name: 'Test' },
      userId: joinerId,
      organizationId: teamId,
      role: 'member',
      skipBillingLogic: true,
      skipSeatValidation: true,
    })

    expect(joined).toMatchObject({ success: true })
    const [pendingInvitation] = await db
      .select({ organizationId: invitation.organizationId, status: invitation.status })
      .from(invitation)
      .where(eq(invitation.id, workspaceInvitationId))
    expect(pendingInvitation).toEqual({ organizationId: null, status: 'pending' })
    const directories = await db
      .select({ organizationId: knowledgeExternalDirectory.organizationId })
      .from(knowledgeExternalDirectory)
      .where(inArray(knowledgeExternalDirectory.organizationId, [personalId, teamId]))
    expect(directories).toEqual([])
  })
})

describe('auditing a personal organization’s retirement', () => {
  it('records the retirement with what moved and what was deleted, once the join commits', async () => {
    const joinerId = await createUser()
    const teamId = await team(await createUser())
    const personalId = await personalOrganizationOf(joinerId)
    await db.insert(copilotChats).values({ userId: joinerId, organizationId: personalId })

    await ensureUserInOrganization({
      actor: { type: 'system', name: 'Test' },
      userId: joinerId,
      organizationId: teamId,
      role: 'member',
      skipBillingLogic: true,
      skipSeatValidation: true,
    })
    await recordPersonalOrganizationAudit(personalId)

    const entries = await db
      .select({ action: auditLog.action, metadata: auditLog.metadata })
      .from(auditLog)
      .where(eq(auditLog.resourceId, personalId))
    expect(entries).toEqual(
      expect.arrayContaining([
        { action: 'organization.created', metadata: expect.objectContaining({ kind: 'personal' }) },
        {
          action: 'organization.deleted',
          metadata: expect.objectContaining({
            targetOrganizationId: teamId,
            chatWorkspaceId: expect.any(String),
            rehomedChatCount: 1,
          }),
        },
      ])
    )
  })

  it('attributes the retirement to whoever made the join, never to the person who joined', async () => {
    const joinerId = await createUser()
    const adminId = await createUser()
    const teamId = await team(adminId)
    const personalId = await personalOrganizationOf(joinerId)

    await ensureUserInOrganization({
      actor: { type: 'user', userId: adminId },
      userId: joinerId,
      organizationId: teamId,
      role: 'member',
      skipBillingLogic: true,
      skipSeatValidation: true,
    })
    await recordPersonalOrganizationAudit(personalId)

    const entries = await db
      .select({ action: auditLog.action, actorId: auditLog.actorId })
      .from(auditLog)
      .where(eq(auditLog.resourceId, personalId))
    expect(entries).toEqual(
      expect.arrayContaining([
        { action: 'organization.created', actorId: joinerId },
        { action: 'organization.deleted', actorId: adminId },
      ])
    )
  })
})

/** Runs the outbox handler for every queued lifecycle audit event of `organizationId`. */
async function recordPersonalOrganizationAudit(organizationId: string): Promise<void> {
  const events = await db
    .select({ id: outboxEvent.id, payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, PERSONAL_ORGANIZATION_AUDIT_EVENT),
        sql`${outboxEvent.payload}->>'organizationId' = ${organizationId}`
      )
    )
  for (const event of events) {
    await personalOrganizationAuditOutboxHandlers[PERSONAL_ORGANIZATION_AUDIT_EVENT](
      event.payload,
      { eventId: event.id } as Parameters<
        (typeof personalOrganizationAuditOutboxHandlers)[typeof PERSONAL_ORGANIZATION_AUDIT_EVENT]
      >[1]
    )
  }
}

/** Resolves once some backend sits waiting on a row lock, i.e. the racing statement is parked. */
/**
 * Runs `write` in a transaction and holds it open, uncommitted, until `release`: the moment a
 * racing request arrives in production. Resolves once `write` has run.
 */
async function holdOpen<T>(write: (tx: DbTransaction) => Promise<T>) {
  let release: () => void = () => undefined
  const held = new Promise<void>((resolve) => {
    release = resolve
  })
  let written: () => void = () => undefined
  const wrote = new Promise<void>((resolve) => {
    written = resolve
  })
  let holderPid = 0
  const settled = db.transaction(async (tx) => {
    holderPid = await backendPid(tx)
    const result = await write(tx)
    written()
    await held
    return result
  })
  await Promise.race([wrote, settled])
  return { release, settled, holderPid }
}

describe('joining a team while the personal organization is still being written to', () => {
  it('keeps a chat committed mid-join instead of cascading it away with the organization', async () => {
    const joinerId = await createUser()
    const teamId = await team(await createUser())
    const personalId = await personalOrganizationOf(joinerId)
    const chatId = generateId()

    let commitChat: () => void = () => undefined
    const chatHeld = new Promise<void>((resolve) => {
      commitChat = resolve
    })
    let chatInserted: () => void = () => undefined
    const inserted = new Promise<void>((resolve) => {
      chatInserted = resolve
    })
    /** Another tab's chat insert: holds `FOR KEY SHARE` on the personal organization until commit. */
    let holderPid = 0
    const otherTab = db.transaction(async (tx) => {
      holderPid = await backendPid(tx)
      await tx
        .insert(copilotChats)
        .values({ id: chatId, userId: joinerId, organizationId: personalId })
      chatInserted()
      await chatHeld
    })
    await inserted

    const join = ensureUserInOrganization({
      actor: { type: 'system', name: 'Test' },
      userId: joinerId,
      organizationId: teamId,
      role: 'member',
      skipBillingLogic: true,
      skipSeatValidation: true,
    })
    await waitForBackendBlockedBy(db, holderPid)
    commitChat()
    await otherTab

    expect(await join).toMatchObject({ success: true })
    const chats = await db
      .select({
        organizationId: copilotChats.organizationId,
        workspaceId: copilotChats.workspaceId,
      })
      .from(copilotChats)
      .where(eq(copilotChats.id, chatId))
    expect(chats).toEqual([{ organizationId: null, workspaceId: expect.any(String) }])
    const retired = await db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, personalId))
    expect(retired).toEqual([])
  })

  it('admits a user accepted by two teams at once to exactly one, moving everything once', async () => {
    const joinerId = await createUser()
    const firstTeamId = await team(await createUser())
    const secondTeamId = await team(await createUser())
    const personalId = await personalOrganizationOf(joinerId)
    await db
      .insert(copilotChats)
      .values({ id: generateId(), userId: joinerId, organizationId: personalId })

    // The first acceptance has joined and moved everything, uncommitted, when the second arrives.
    const {
      release,
      settled: first,
      holderPid,
    } = await holdOpen((tx) =>
      ensureUserInOrganizationTx(tx, {
        actor: { type: 'system', name: 'Test' },
        userId: joinerId,
        organizationId: firstTeamId,
        role: 'member',
        skipBillingLogic: true,
        skipSeatValidation: true,
      })
    )
    const second = ensureUserInOrganization({
      actor: { type: 'system', name: 'Test' },
      userId: joinerId,
      organizationId: secondTeamId,
      role: 'member',
      skipBillingLogic: true,
      skipSeatValidation: true,
    })
    await waitForBackendBlockedBy(db, holderPid)
    release()

    expect(await first).toMatchObject({ success: true, alreadyMember: false })
    expect(await second).toMatchObject({
      success: false,
      failureCode: 'already-in-other-organization',
    })
    const memberships = await db
      .select({ organizationId: member.organizationId })
      .from(member)
      .where(eq(member.userId, joinerId))
    expect(memberships).toEqual([{ organizationId: firstTeamId }])
    const chats = await db
      .select({
        organizationId: copilotChats.organizationId,
        workspaceId: copilotChats.workspaceId,
      })
      .from(copilotChats)
      .where(eq(copilotChats.userId, joinerId))
    expect(chats).toEqual([{ organizationId: null, workspaceId: expect.any(String) }])
    const personal = await db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.id, personalId))
    expect(personal).toEqual([])
  })

  it('leaves a user who joins a team during first-page provisioning in that team alone', async () => {
    const joinerId = await createUser()
    const teamId = await team(await createUser())

    // The join has written its membership, uncommitted, when the first page load provisions.
    const {
      release,
      settled: joined,
      holderPid,
    } = await holdOpen((tx) =>
      ensureUserInOrganizationTx(tx, {
        actor: { type: 'system', name: 'Test' },
        userId: joinerId,
        organizationId: teamId,
        role: 'member',
        skipBillingLogic: true,
        skipSeatValidation: true,
      })
    )
    const provisioned = createPersonalOrganization(joinerId)
    await waitForBackendBlockedBy(db, holderPid)
    release()

    expect(await joined).toMatchObject({ success: true })
    expect(await provisioned).toBe(teamId)
    const memberships = await db
      .select({ organizationId: member.organizationId, kind: organization.kind })
      .from(member)
      .innerJoin(organization, eq(organization.id, member.organizationId))
      .where(eq(member.userId, joinerId))
    expect(memberships).toEqual([{ organizationId: teamId, kind: 'team' }])
    const orphans = await db
      .select({ id: organization.id })
      .from(organization)
      .where(eq(organization.slug, `personal-${joinerId.toLowerCase()}`))
    expect(orphans).toEqual([])
  })
})

describe('joining a team while an invitation into a personal workspace is being accepted', () => {
  it('queues behind the acceptance before taking the joiner’s billing identity', async () => {
    const joinerId = await createUser()
    const teamId = await team(await createUser())
    const personalId = await personalOrganizationOf(joinerId)
    const personalWorkspace = await db.transaction((tx) =>
      createDefaultPersonalWorkspaceInTransaction(tx, {
        userId: joinerId,
        userName: 'Join Test',
        personalOrganizationId: personalId,
      })
    )

    // The acceptance holds the workspace's advisory lock and row, as it does while it decides.
    const {
      release,
      settled: acceptance,
      holderPid,
    } = await holdOpen(async (tx) => {
      await acquireInvitationMutationLocks(tx, {
        invitationIds: [],
        workspaceIds: [personalWorkspace.id],
      })
      await tx.execute(sql`SELECT id FROM workspace WHERE id = ${personalWorkspace.id} FOR UPDATE`)
    })
    const join = ensureUserInOrganization({
      actor: { type: 'system', name: 'Test' },
      userId: joinerId,
      organizationId: teamId,
      role: 'member',
      skipBillingLogic: true,
      skipSeatValidation: true,
    })
    await waitForBackendBlockedBy(db, holderPid)
    const identityFree = await db.transaction((tx) =>
      tryAcquireAdvisoryXactLock(tx, 'user_billing_identity', `user-billing-identity:${joinerId}`)
    )
    release()
    await acceptance
    const joined = await join

    expect(identityFree).toBe(true)
    expect(joined).toMatchObject({ success: true })
  })
})

describe('converting a personal organization while an invitation into it is being accepted', () => {
  it('queues behind the acceptance before taking the organization and billing locks', async () => {
    const ownerId = await createUser()
    const personalId = await personalOrganizationOf(ownerId)
    const personalWorkspace = await db.transaction((tx) =>
      createDefaultPersonalWorkspaceInTransaction(tx, {
        userId: ownerId,
        userName: 'Join Test',
        personalOrganizationId: personalId,
      })
    )

    const {
      release,
      settled: acceptance,
      holderPid,
    } = await holdOpen((tx) =>
      acquireInvitationMutationLocks(tx, {
        invitationIds: [],
        workspaceIds: [personalWorkspace.id],
      })
    )
    const conversion = db.transaction((tx) => lockPersonalOrganizationForConversionTx(tx, ownerId))
    await waitForBackendBlockedBy(db, holderPid)
    const [organizationFree, identityFree] = await db.transaction(async (tx) => [
      await tryAcquireAdvisoryXactLock(
        tx,
        'organization_mutation',
        `organization-mutation:${personalId}`
      ),
      await tryAcquireAdvisoryXactLock(
        tx,
        'user_billing_identity',
        `user-billing-identity:${ownerId}`
      ),
    ])
    release()
    await acceptance

    expect({ organizationFree, identityFree }).toEqual({
      organizationFree: true,
      identityFree: true,
    })
    expect(await conversion).toBe(personalId)
  })
})

describe('team-only configuration on a personal organization', () => {
  it('refuses per-member usage limits with a typed error', async () => {
    const ownerId = await createUser()
    const personalId = await personalOrganizationOf(ownerId)

    await expect(setOrgMemberUsageLimit(personalId, ownerId, 25, ownerId)).rejects.toMatchObject({
      code: 'forbidden',
      message: 'Only team organizations can use per-member usage limits.',
    })
  })

  it.runIf(migrated)('refuses BYOK keys and Generic Secrets for every writer', async () => {
    const ownerId = await createUser()
    const personalId = await personalOrganizationOf(ownerId)
    const teamId = await team(await createUser())

    expect(
      await postgresErrorCode(
        db.insert(organizationBYOKKeys).values({
          id: generateId(),
          organizationId: personalId,
          providerId: 'openai',
          encryptedApiKey: 'ciphertext',
        })
      )
    ).toBe('23514')
    expect(
      await postgresErrorCode(
        db
          .insert(organizationSecretSource)
          .values({ id: generateId(), organizationId: personalId, mode: 'member' })
      )
    ).toBe('23514')
    expect(
      await postgresErrorCode(
        db
          .insert(organizationSecretSource)
          .values({ id: generateId(), organizationId: teamId, mode: 'member' })
      )
    ).toBeUndefined()
  })

  it.runIf(migrated)(
    'refuses a join over team-only rows written around the guards, naming no table',
    async () => {
      const joinerId = await createUser()
      const teamId = await team(await createUser())
      const personalId = await personalOrganizationOf(joinerId)
      await db.transaction(async (tx) => {
        await tx.execute(sql`SET LOCAL session_replication_role = replica`)
        await tx.insert(organizationBYOKKeys).values({
          id: generateId(),
          organizationId: personalId,
          providerId: 'openai',
          encryptedApiKey: 'ciphertext',
        })
      })

      await expect(
        db.transaction((tx) =>
          ensureUserInOrganizationTx(tx, {
            actor: { type: 'system', name: 'Test' },
            userId: joinerId,
            organizationId: teamId,
            role: 'member',
            skipBillingLogic: true,
            skipSeatValidation: true,
          })
        )
      ).rejects.toMatchObject({
        code: 'conflict',
        message:
          "This account's personal organization holds data that cannot move into another organization.",
      })
      const memberships = await db
        .select({ organizationId: member.organizationId })
        .from(member)
        .where(eq(member.userId, joinerId))
      expect(memberships).toEqual([{ organizationId: personalId }])
    }
  )

  it.runIf(migrated)('leaves no organization-scoped table unclassified', async () => {
    const rows = await db.execute<{ table_name: string }>(sql`
      SELECT DISTINCT c.conrelid::regclass::text AS table_name
      FROM pg_constraint c
      WHERE c.contype = 'f'
        AND c.confrelid = 'organization'::regclass
        AND c.confdeltype = 'c'
        AND NOT EXISTS (
          SELECT 1 FROM pg_trigger t
          JOIN pg_proc p ON p.oid = t.tgfoid
          WHERE t.tgrelid = c.conrelid
            AND p.proname = 'refuse_personal_organization_configuration'
        )
      ORDER BY 1
    `)

    /**
     * Moved (chats and runs into the owner's workspace, meeting chats with their meetings), keyed
     * or dropped by `retirePersonalOrganizationTx`; the membership is deleted.
     */
    expect(rows.map((row) => row.table_name)).toEqual([
      'assistant_tool_permission',
      'copilot_chats',
      'copilot_organization_request_stops',
      'copilot_runs',
      'credential',
      'invitation',
      'knowledge_base',
      'knowledge_connector_member',
      'knowledge_external_directory',
      'knowledge_external_group',
      'mcp_server_oauth',
      'mcp_servers',
      'meeting',
      'member',
      'mothership_benchmarks',
      'mothership_memory_selections',
      'mothership_memory_spaces',
      'organization_access_request_settings',
      'organization_member_activity_daily',
      'organization_search_history',
      'organization_search_integration_daily',
      'organization_search_mcp_invocation',
      'pending_credential_draft',
      'permission_access_request',
      'sim_link',
      'workspace_files',
    ])
  })
})

describe('checking what would cascade away with a personal organization', () => {
  it('sees a cascading table a migration added after an earlier check in the same process', async () => {
    const personalId = await personalOrganizationOf(await createUser())
    const table = `cascade_probe_${generateId().replaceAll('-', '')}`
    expect(
      await db.transaction((tx) => findCascadingOrganizationContentTx(tx, personalId))
    ).toBeNull()

    try {
      await db.execute(sql`
        CREATE TABLE ${sql.identifier(table)} (
          organization_id text NOT NULL REFERENCES organization(id) ON DELETE CASCADE
        )
      `)
      await db.execute(sql`INSERT INTO ${sql.identifier(table)} VALUES (${personalId})`)

      expect(await db.transaction((tx) => findCascadingOrganizationContentTx(tx, personalId))).toBe(
        table
      )
    } finally {
      await db.execute(sql`DROP TABLE IF EXISTS ${sql.identifier(table)}`)
    }
  })
})

describe('starting a team from a personal organization while it is being changed', () => {
  it('queues behind an acceptance holding a personal workspace before taking the owner’s billing identity', async () => {
    const ownerId = await createUser()
    const personalId = await personalOrganizationOf(ownerId)
    const personalWorkspace = await db.transaction((tx) =>
      createDefaultPersonalWorkspaceInTransaction(tx, {
        userId: ownerId,
        userName: 'Join Test',
        personalOrganizationId: personalId,
      })
    )

    const {
      release,
      settled: acceptance,
      holderPid,
    } = await holdOpen(async (tx) => {
      await acquireInvitationMutationLocks(tx, {
        invitationIds: [],
        workspaceIds: [personalWorkspace.id],
      })
      await tx.execute(sql`SELECT id FROM workspace WHERE id = ${personalWorkspace.id} FOR UPDATE`)
    })
    const conversion = team(ownerId)
    await waitForBackendBlockedBy(db, holderPid)
    const identityFree = await db.transaction((tx) =>
      tryAcquireAdvisoryXactLock(tx, 'user_billing_identity', `user-billing-identity:${ownerId}`)
    )
    release()
    await acceptance

    expect(identityFree).toBe(true)
    expect(await conversion).toBe(personalId)
  })

  it('refuses, with a typed error, an owner who already belongs to a team', async () => {
    const ownerId = await createUser()
    await personalOrganizationOf(ownerId)
    const teamId = await team(await createUser())
    expect(
      await ensureUserInOrganization({
        actor: { type: 'system', name: 'Test' },
        userId: ownerId,
        organizationId: teamId,
        role: 'member',
        skipBillingLogic: true,
        skipSeatValidation: true,
      })
    ).toMatchObject({ success: true })

    const refusal = await team(ownerId).then(
      () => null,
      (error: unknown) => error
    )
    expect(refusal).toBeInstanceOf(OrganizationOwnerAlreadyInTeamError)
    expect(refusal).toMatchObject({
      code: 'conflict',
      message: ALREADY_IN_ANOTHER_ORGANIZATION_MESSAGE,
    })
  })

  it('refuses Enterprise issuance when the personal organization became a team while it waited', async () => {
    const ownerId = await createUser()
    const personalId = await personalOrganizationOf(ownerId)

    const { release, settled, holderPid } = await holdOpen(async (tx) => {
      await acquireOrganizationMutationLock(tx, personalId)
      await tx.update(organization).set({ kind: 'team' }).where(eq(organization.id, personalId))
    })
    const issuance = issueEnterpriseProvisioning({
      ownerUserId: ownerId,
      organizationName: 'Enterprise',
      invoiceAmountUsd: 100,
      seats: 5,
      requestedByEmail: 'operator@join.test',
      requestedByUserId: null,
    }).then(
      () => null,
      (error: unknown) => error
    )
    await waitForBackendBlockedBy(db, holderPid)
    release()
    await settled

    expect(await issuance).toMatchObject({
      message:
        "The selected user's organization changed while issuance was starting; retry the request",
    })
  })
})
