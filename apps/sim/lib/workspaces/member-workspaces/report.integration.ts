/**
 * The retired workspace report against real PostgreSQL: what a departed member's workspace holds,
 * who may read it, and the webhook event and email its retirement sends.
 */
import type { OrganizationApiKeyPrincipal, Principal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  chat,
  contentUseTracking,
  document,
  documentLastUsed,
  knowledgeBase,
  member,
  organization,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
  outboxEvent,
  permissions,
  project,
  subscription,
  user,
  userStats,
  userTableDefinitions,
  webhook,
  workflow,
  workflowDeploymentVersion,
  workflowMcpServer,
  workflowSchedule,
  workspace,
  workspaceFileLastUsed,
  workspaceFiles,
} from '@sim/db/schema'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, or, sql } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/audit', () => auditMock)
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isHosted: true,
  isBillingEnabled: true,
}))
/** Post-commit integrations of joins and removals are outside this suite. */
vi.mock('@/lib/auth/session-policy', () => ({ applySessionPolicyToNewMember: vi.fn() }))
vi.mock('@/lib/billing/core/usage', () => ({
  createUserStatsIfMissing: vi.fn(),
  syncUsageLimitsFromSubscription: vi.fn(),
}))
vi.mock('@/lib/posthog/server', () => ({ captureServerEvent: vi.fn() }))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

import type { RetiredWorkspaceReportKind } from '@/lib/api/contracts/v2/retired-workspaces'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import { ensureMemberWorkspace } from '@/lib/workspaces/member-workspaces/provision'
import {
  listRetiredWorkspaceReportItems,
  readRetiredWorkspaceReport,
} from '@/lib/workspaces/member-workspaces/report'
import { restoreMemberWorkspace } from '@/lib/workspaces/member-workspaces/retired'
import {
  RETIRED_WORKSPACE_NOTICE_DELAY_MS,
  type RetiredWorkspaceNoticePayload,
} from '@/lib/workspaces/retirement/notice'
import { RETIRED_WORKSPACE_NOTICE_EVENT } from '@/lib/workspaces/retirement/notice-event'
import { retiredWorkspaceNoticeOutboxHandlers } from '@/lib/workspaces/retirement/notice-handler'
import { RETIRED_WORKSPACE_RETENTION_DAYS } from '@/lib/workspaces/retirement/state'

const DAY_MS = 24 * 60 * 60 * 1000
const HOUR_MS = 60 * 60 * 1000

describe('retired workspace report in PostgreSQL', () => {
  let organizationId: string
  let otherOrganizationId: string
  let ownerId: string
  let adminId: string
  let bannedAdminId: string
  let colleagueId: string
  let leaverId: string
  let secondLeaverId: string
  let otherOwnerId: string
  let workspaceId: string
  const userIds: string[] = []
  const emailOf = (userId: string) => `${userId}@retired-report.test`

  async function insertUsers(count: number): Promise<string[]> {
    const ids = Array.from({ length: count }, () => generateId())
    userIds.push(...ids)
    const now = new Date()
    await db.insert(user).values(
      ids.map((id) => ({
        id,
        name: `Lee ${id}`,
        email: emailOf(id),
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(userStats)
      .values(ids.map((id) => ({ id: generateId(), userId: id, billingBlocked: false })))
    return ids
  }

  async function insertOrganization(id: string) {
    const now = new Date()
    await db.insert(organization).values({
      id,
      name: `Report ${id}`,
      slug: id,
      memberWorkspacesEnabled: true,
      createdAt: now,
    })
    await db.insert(subscription).values({
      id: generateId(),
      plan: 'enterprise',
      referenceId: id,
      status: 'active',
      seats: 100,
      metadata: { plan: 'enterprise', referenceId: id, seats: 100, monthlyPrice: 100 },
      periodStart: now,
      periodEnd: new Date(now.getTime() + DAY_MS),
    })
  }

  async function memberWorkspaceOf(userId: string): Promise<string> {
    expect(await ensureMemberWorkspace({ organizationId, userId })).toBe('created')
    const [row] = await db
      .select({ id: workspace.id })
      .from(workspace)
      .where(eq(workspace.memberUserId, userId))
    return row.id
  }

  async function removeMember(userId: string) {
    const [membership] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.userId, userId), eq(member.organizationId, organizationId)))
    const removed = await removeUserFromOrganization({
      userId,
      organizationId,
      memberId: membership.id,
      skipBillingLogic: true,
    })
    expect(removed.success).toBe(true)
  }

  function session(userId: string): SessionPrincipal {
    return { kind: 'session', userId, sessionId: generateId() }
  }

  function organizationKey(
    scopes: OrganizationApiKeyPrincipal['scopes'],
    keyOrganizationId = organizationId
  ): OrganizationApiKeyPrincipal {
    return {
      kind: 'organization_api_key',
      organizationId: keyOrganizationId,
      keyId: generateId(),
      keyName: 'Report automation',
      scopes,
    }
  }

  function readReport(principal: Principal = session(ownerId), target = workspaceId) {
    return readRetiredWorkspaceReport.execute({
      principal,
      input: { organizationId, workspaceId: target },
    })
  }

  function listItems(
    kind: RetiredWorkspaceReportKind,
    options: { limit?: number; cursorKeys?: (string | number)[] } = {}
  ) {
    return listRetiredWorkspaceReportItems.execute({
      principal: session(ownerId),
      input: {
        organizationId,
        workspaceId,
        kind,
        sortOrder: 'asc',
        limit: options.limit ?? 50,
        cursorKeys: options.cursorKeys,
      },
    })
  }

  /** Every page of one kind, a page of one item at a time. */
  async function listAllOneByOne(kind: RetiredWorkspaceReportKind) {
    const names: string[] = []
    let cursorKeys: (string | number)[] | undefined
    for (let page = 0; page < 10; page++) {
      const result = await listItems(kind, { limit: 1, cursorKeys })
      names.push(...result.data.map((item) => item.name))
      if (!result.nextCursorKeys) return names
      cursorKeys = result.nextCursorKeys
    }
    throw new Error('paging did not end')
  }

  /** When content-use recording began in this database, starting it if nothing has yet. */
  async function trackingStartedAt(): Promise<Date> {
    await db
      .insert(contentUseTracking)
      .values({ id: 'content-use', trackingStartedAt: new Date(Date.now() - 30 * DAY_MS) })
      .onConflictDoNothing()
    const [row] = await db.select().from(contentUseTracking)
    return row.trackingStartedAt
  }

  /** One of every kind of item, in the leaver's workspace. */
  async function seedItems() {
    const now = new Date()
    const deployedId = generateId()
    const draftId = generateId()
    const versionId = generateId()
    await db.insert(workflow).values([
      {
        id: deployedId,
        workspaceId,
        userId: leaverId,
        name: 'Alpha flow',
        isDeployed: true,
        deployedAt: now,
        runCount: 3,
        lastRunAt: now,
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: draftId,
        workspaceId,
        userId: leaverId,
        name: 'Beta flow',
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
      },
      {
        id: generateId(),
        workspaceId,
        userId: leaverId,
        name: 'Archived flow',
        lastSynced: now,
        createdAt: now,
        updatedAt: now,
        archivedAt: now,
      },
    ])
    await db.insert(workflowDeploymentVersion).values({
      id: versionId,
      workflowId: deployedId,
      version: 1,
      isActive: true,
      state: { blocks: {}, edges: [], loops: {}, parallels: {} },
    })
    await db.insert(workflowSchedule).values({
      id: generateId(),
      workflowId: deployedId,
      deploymentVersionId: versionId,
      blockId: 'schedule',
      triggerType: 'schedule',
      cronExpression: '0 9 * * 1',
      timezone: 'UTC',
      status: 'active',
    })
    await db.insert(webhook).values({
      id: generateId(),
      workflowId: deployedId,
      blockId: 'trigger',
      path: `report-${generateId()}`,
      provider: 'slack',
      providerConfig: {},
      deploymentVersionId: versionId,
    })
    await db.insert(chat).values({
      id: generateId(),
      workflowId: deployedId,
      userId: leaverId,
      identifier: `report-${generateId()}`,
      title: 'Support chat',
    })
    await db.insert(workflowMcpServer).values({
      id: generateId(),
      workspaceId,
      createdBy: leaverId,
      name: 'Tools server',
    })

    const knowledgeBaseId = generateId()
    const documentId = generateId()
    await db.insert(knowledgeBase).values({
      id: knowledgeBaseId,
      userId: leaverId,
      workspaceId,
      name: 'Playbooks',
    })
    await db.insert(document).values({
      id: documentId,
      knowledgeBaseId,
      filename: 'playbook.pdf',
      fileUrl: 'https://files.example.test/playbook.pdf',
      fileSize: 10,
      mimeType: 'application/pdf',
    })
    await db.insert(documentLastUsed).values({ documentId, lastUsedAt: now })
    await db.insert(userTableDefinitions).values({
      id: generateId(),
      workspaceId,
      name: 'Leads',
      schema: { columns: [] },
      createdBy: leaverId,
      rowCount: 7,
    })

    const started = await trackingStartedAt()
    const after = new Date(started.getTime() + HOUR_MS)
    const usedFileId = generateId()
    const file = (name: string, uploadedAt: Date, id = generateId()) => ({
      id,
      key: `workspace/${workspaceId}/${id}`,
      userId: leaverId,
      workspaceId,
      context: 'workspace',
      originalName: name,
      contentType: 'text/csv',
      sizeBytes: 100,
      uploadedAt,
    })
    await db
      .insert(workspaceFiles)
      .values([
        file('a-used.csv', after, usedFileId),
        file('b-unused.csv', after),
        file('c-older.csv', new Date(started.getTime() - DAY_MS)),
      ])
    await db.insert(workspaceFileLastUsed).values({ fileId: usedFileId, lastUsedAt: now })
  }

  beforeEach(async () => {
    vi.stubEnv('DB_TX_TRIPWIRE', 'throw')
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    emailMailerMockFns.mockSendEmail.mockReset()
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
    organizationId = generateId()
    otherOrganizationId = generateId()
    await insertOrganization(organizationId)
    await insertOrganization(otherOrganizationId)
    ;[ownerId, adminId, bannedAdminId, colleagueId, leaverId, secondLeaverId, otherOwnerId] =
      await insertUsers(7)
    await db.update(user).set({ banned: true }).where(eq(user.id, bannedAdminId))
    await db.insert(member).values([
      { id: generateId(), userId: ownerId, organizationId, role: 'owner' },
      { id: generateId(), userId: adminId, organizationId, role: 'admin' },
      { id: generateId(), userId: bannedAdminId, organizationId, role: 'admin' },
      { id: generateId(), userId: colleagueId, organizationId, role: 'member' },
      { id: generateId(), userId: leaverId, organizationId, role: 'member' },
      { id: generateId(), userId: secondLeaverId, organizationId, role: 'member' },
      {
        id: generateId(),
        userId: otherOwnerId,
        organizationId: otherOrganizationId,
        role: 'owner',
      },
    ])
    workspaceId = await memberWorkspaceOf(leaverId)
  })

  afterEach(async () => {
    vi.unstubAllEnvs()
    const organizationIds = [organizationId, otherOrganizationId]
    const workspaces = await db
      .select({ id: workspace.id, projectId: workspace.projectId })
      .from(workspace)
      .where(
        or(inArray(workspace.organizationId, organizationIds), inArray(workspace.ownerId, userIds))
      )
    if (workspaces.length > 0) {
      await db.delete(workspaceFiles).where(
        inArray(
          workspaceFiles.workspaceId,
          workspaces.map((row) => row.id)
        )
      )
      await db.delete(workspace).where(
        inArray(
          workspace.id,
          workspaces.map((row) => row.id)
        )
      )
      await db.delete(project).where(
        inArray(
          project.id,
          workspaces.map((row) => row.projectId)
        )
      )
    }
    for (const id of organizationIds) {
      await db.delete(outboxEvent).where(sql`${outboxEvent.payload}->>'organizationId' = ${id}`)
      await db.delete(subscription).where(eq(subscription.referenceId, id))
      await db.delete(organization).where(eq(organization.id, id))
    }
    await db.delete(permissions).where(inArray(permissions.userId, userIds))
    await db.delete(user).where(inArray(user.id, userIds.splice(0)))
  })

  describe('once the member has left', () => {
    beforeEach(async () => {
      await seedItems()
      await removeMember(leaverId)
    })

    it('counts every kind and names the workspace and when it is deleted', async () => {
      const { workspace: summary, counts } = await readReport()
      expect(summary.memberUserId).toBe(leaverId)
      expect(summary.member?.email).toBe(emailOf(leaverId))
      expect(summary.deletesAt.getTime() - summary.retiredAt.getTime()).toBe(
        RETIRED_WORKSPACE_RETENTION_DAYS * DAY_MS
      )
      /** The member workspace starts with its default agent workflow. */
      expect(counts).toEqual({
        workflow: 3,
        schedule: 1,
        deployment: 4,
        knowledge_base: 1,
        table: 1,
        file: 3,
      })
    })

    it('pages every kind in name order without repeating or dropping an item', async () => {
      expect(await listAllOneByOne('workflow')).toEqual([
        'Alpha flow',
        'Beta flow',
        'default-agent',
      ])
      expect(await listAllOneByOne('schedule')).toEqual(['Alpha flow'])
      expect(await listAllOneByOne('deployment')).toEqual([
        'Alpha flow',
        'Alpha flow',
        'Support chat',
        'Tools server',
      ])
      expect(await listAllOneByOne('knowledge_base')).toEqual(['Playbooks'])
      expect(await listAllOneByOne('table')).toEqual(['Leads'])
      expect(await listAllOneByOne('file')).toEqual(['a-used.csv', 'b-unused.csv', 'c-older.csv'])
    })

    it('describes each kind and every item is pending', async () => {
      const [workflows, deployments, knowledgeBases, tables] = await Promise.all([
        listItems('workflow'),
        listItems('deployment'),
        listItems('knowledge_base'),
        listItems('table'),
      ])
      expect(workflows.data.map((item) => [item.name, item.usage])).toEqual([
        ['Alpha flow', 'used'],
        ['Beta flow', 'never_used'],
        ['default-agent', 'never_used'],
      ])
      expect(
        deployments.data.map((item) => item.kind === 'deployment' && item.deploymentType).sort()
      ).toEqual(['api', 'chat', 'mcp_server', 'webhook'])
      expect(knowledgeBases.data[0]).toMatchObject({ documentCount: 1, usage: 'used' })
      expect(tables.data[0]).toMatchObject({ rowCount: 7, usage: 'not_tracked' })
      for (const page of [workflows, deployments, knowledgeBases, tables]) {
        expect(page.data.every((item) => item.status === 'pending')).toBe(true)
      }
    })

    it('tells a used file from one never used and one older than use tracking', async () => {
      const files = await listItems('file')
      expect(files.data.map((item) => [item.name, item.usage, item.lastUsedAt !== null])).toEqual([
        ['a-used.csv', 'used', true],
        ['b-unused.csv', 'never_used', false],
        ['c-older.csv', 'not_tracked', false],
      ])
    })

    it('admits an organization key only with its scope and only for its organization', async () => {
      await expect(readReport(organizationKey(['retired-workspaces:read']))).resolves.toMatchObject(
        { workspace: { id: workspaceId } }
      )
      await expect(readReport(organizationKey(['org-members:read']))).rejects.toMatchObject({
        name: 'OrganizationApiKeyNotPermittedError',
      })
      await expect(
        readReport(organizationKey(['retired-workspaces:read'], otherOrganizationId))
      ).rejects.toMatchObject({ name: 'OrganizationApiKeyNotPermittedError' })
    })

    it('refuses an ordinary member', async () => {
      await expect(readReport(session(colleagueId))).rejects.toMatchObject({ code: 'forbidden' })
    })

    it('sends a workspace.retired event to a subscribed endpoint', async () => {
      await db.insert(organizationWebhookEndpoint).values({
        id: generateId(),
        organizationId,
        url: 'https://hooks.example.test/sim',
        eventTypes: ['workspace.retired'],
        encryptedSecret: 'not-read-by-these-tests',
      })
      const secondWorkspaceId = await memberWorkspaceOf(secondLeaverId)
      await removeMember(secondLeaverId)

      const events = await db
        .select({ type: organizationWebhookEvent.type, payload: organizationWebhookEvent.payload })
        .from(organizationWebhookEvent)
        .where(eq(organizationWebhookEvent.organizationId, organizationId))
      expect(events).toHaveLength(1)
      const { workspace: summary } = await readReport(session(ownerId), secondWorkspaceId)
      expect(events[0].type).toBe('workspace.retired')
      expect((events[0].payload as { data: unknown }).data).toEqual({
        workspaceId: secondWorkspaceId,
        memberUserId: secondLeaverId,
        deletesAt: summary.deletesAt.toISOString(),
      })
    })

    it('emails owners and admins once for retirements close together, skipping blocked accounts', async () => {
      const secondWorkspaceId = await memberWorkspaceOf(secondLeaverId)
      await removeMember(secondLeaverId)

      const notices = await db
        .select({
          id: outboxEvent.id,
          payload: outboxEvent.payload,
          availableAt: outboxEvent.availableAt,
        })
        .from(outboxEvent)
        .where(
          and(
            eq(outboxEvent.eventType, RETIRED_WORKSPACE_NOTICE_EVENT),
            sql`${outboxEvent.payload} ->> 'organizationId' = ${organizationId}`
          )
        )
      expect(notices).toHaveLength(1)
      expect((notices[0].payload as RetiredWorkspaceNoticePayload).workspaceIds).toEqual([
        workspaceId,
        secondWorkspaceId,
      ])
      expect(notices[0].availableAt.getTime()).toBeGreaterThan(
        Date.now() + RETIRED_WORKSPACE_NOTICE_DELAY_MS / 2
      )

      await db
        .update(outboxEvent)
        .set({ availableAt: new Date(Date.now() - 1_000) })
        .where(eq(outboxEvent.id, notices[0].id))
      expect(
        await processOutboxEventById(notices[0].id, retiredWorkspaceNoticeOutboxHandlers)
      ).toBe('completed')
      const sent = emailMailerMockFns.mockSendEmail.mock.calls.map(
        ([options]) => (options as { to: string; html: string }).to
      )
      expect(sent.sort()).toEqual([emailOf(ownerId), emailOf(adminId)].sort())
      const [{ html }] = emailMailerMockFns.mockSendEmail.mock.calls[0] as [{ html: string }]
      expect(html).toContain(`report=${workspaceId}`)
      expect(html).toContain(`report=${secondWorkspaceId}`)
    })

    it('sends nothing for a workspace restored before the notice goes out', async () => {
      await db
        .insert(member)
        .values({ id: generateId(), userId: leaverId, organizationId, role: 'member' })
      expect(await restoreMemberWorkspace({ organizationId, userId: leaverId })).toBe(true)
      const [notice] = await db
        .select({ id: outboxEvent.id })
        .from(outboxEvent)
        .where(
          and(
            eq(outboxEvent.eventType, RETIRED_WORKSPACE_NOTICE_EVENT),
            sql`${outboxEvent.payload} ->> 'organizationId' = ${organizationId}`
          )
        )
      await db
        .update(outboxEvent)
        .set({ availableAt: new Date(Date.now() - 1_000) })
        .where(eq(outboxEvent.id, notice.id))
      await processOutboxEventById(notice.id, retiredWorkspaceNoticeOutboxHandlers)
      expect(emailMailerMockFns.mockSendEmail).not.toHaveBeenCalled()
    })
  })

  it('answers not found for a workspace that is not retired, in another organization, or deleted', async () => {
    await expect(readReport()).rejects.toMatchObject({ code: 'not_found' })

    await removeMember(leaverId)
    await expect(readReport()).resolves.toBeDefined()
    await expect(
      readRetiredWorkspaceReport.execute({
        principal: session(otherOwnerId),
        input: { organizationId: otherOrganizationId, workspaceId },
      })
    ).rejects.toMatchObject({ code: 'not_found' })

    await db.update(workspace).set({ archivedAt: new Date() }).where(eq(workspace.id, workspaceId))
    await expect(readReport()).rejects.toMatchObject({ code: 'not_found' })
  })
})
