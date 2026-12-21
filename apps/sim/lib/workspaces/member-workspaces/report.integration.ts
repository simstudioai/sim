/**
 * The retired workspace report against real PostgreSQL: what a departed member's workspace holds,
 * who may read it, and the webhook event and email its retirement sends.
 */
import type { OrganizationApiKeyPrincipal, Principal, SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  chat,
  document,
  documentLastUsed,
  knowledgeBase,
  knowledgeConnector,
  member,
  organization,
  organizationApiKey,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
  outboxEvent,
  permissions,
  project,
  retiredWorkspaceItemOutcome,
  subscription,
  user,
  userStats,
  userTableDefinitions,
  webhook,
  workflow,
  workflowDeploymentVersion,
  workflowExecutionLogs,
  workflowExecutionSnapshots,
  workflowMcpServer,
  workflowSchedule,
  workspace,
  workspaceFileLastUsed,
  workspaceFiles,
} from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { auditMock } from '@sim/testing/mocks/audit.mock'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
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
const authState = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: authState.userId }, session: { id: 'session-fixture' } }),
}))
vi.mock('@/lib/projects/rollout.server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/projects/rollout.server')>()),
  requireProjectApiEnabled: async () => {},
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

import { generateOrganizationApiKey, hashApiKey } from '@/lib/api-key/crypto'
import {
  RETIRED_WORKSPACE_REPORT_KINDS,
  type RetiredWorkspaceItem,
  type RetiredWorkspaceReportKind,
} from '@/lib/api/contracts/v2/retired-workspaces'
import { removeUserFromOrganization } from '@/lib/billing/organizations/membership'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import type { SettingsContext } from '@/lib/mothership/application/settings-context'
import { settingsOperations } from '@/lib/mothership/tools/server/settings-operations'
import { listOrganizationWorkspaces } from '@/lib/organizations/application/reads'
import { archiveProject } from '@/lib/projects/application/use-cases'
import { disableUserResources } from '@/lib/workflows/lifecycle'
import { archiveWorkspace } from '@/lib/workspaces/lifecycle'
import { ensureMemberWorkspace } from '@/lib/workspaces/member-workspaces/provision'
import {
  listRetiredWorkspaceReportItems,
  readRetiredWorkspaceReport,
} from '@/lib/workspaces/member-workspaces/report'
import {
  archiveExpiredRetiredWorkspaces,
  deleteRetiredWorkspace,
  restoreMemberWorkspace,
} from '@/lib/workspaces/member-workspaces/retired'
import {
  RETIRED_WORKSPACE_NOTICE_DELAY_MS,
  type RetiredWorkspaceNoticePayload,
} from '@/lib/workspaces/retirement/notice'
import { RETIRED_WORKSPACE_NOTICE_EVENT } from '@/lib/workspaces/retirement/notice-event'
import { retiredWorkspaceNoticeOutboxHandlers } from '@/lib/workspaces/retirement/notice-handler'
import { RETIRED_WORKSPACE_RETENTION_DAYS } from '@/lib/workspaces/retirement/state'
import { GET as itemsRoute } from '@/app/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report/items/route'
import { GET as reportRoute } from '@/app/api/v2/organizations/[organizationId]/retired-workspaces/[workspaceId]/report/route'
import { DELETE as deleteWorkspaceRoute } from '@/app/api/workspaces/[id]/route'

const DAY_MS = 24 * 60 * 60 * 1000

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

  function noticeOfOrganization() {
    return and(
      eq(outboxEvent.eventType, RETIRED_WORKSPACE_NOTICE_EVENT),
      sql`${outboxEvent.payload} ->> 'organizationId' = ${organizationId}`
    )
  }

  function notices() {
    return db.select({ id: outboxEvent.id }).from(outboxEvent).where(noticeOfOrganization())
  }

  /** Runs the notice job once, now, as the outbox worker would when it is due. */
  async function runNotice(id: string) {
    await db
      .update(outboxEvent)
      .set({ availableAt: new Date(Date.now() - 1_000) })
      .where(eq(outboxEvent.id, id))
    return processOutboxEventById(id, retiredWorkspaceNoticeOutboxHandlers)
  }

  /** Every address a send was attempted to, in order, failed sends included. */
  function sentTo(): string[] {
    return emailMailerMockFns.mockSendEmail.mock.calls.map(([options]) => options.to)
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
    /** A disconnected source still restorable: its documents are hidden, so they are not counted. */
    const heldConnectorId = generateId()
    await db.insert(knowledgeConnector).values({
      id: heldConnectorId,
      knowledgeBaseId,
      connectorType: 'confluence',
      sourceConfig: {},
      status: 'paused',
      restorableUntil: new Date(now.getTime() + 24 * 60 * 60 * 1000),
    })
    const playbook = {
      knowledgeBaseId,
      filename: 'playbook.pdf',
      fileUrl: 'https://files.example.test/playbook.pdf',
      fileSize: 10,
      mimeType: 'application/pdf',
    }
    await db.insert(document).values([
      { ...playbook, id: documentId },
      { ...playbook, id: generateId(), connectorId: heldConnectorId },
    ])
    await db.insert(documentLastUsed).values({ documentId, lastUsedAt: now })
    await db.insert(userTableDefinitions).values({
      id: generateId(),
      workspaceId,
      name: 'Leads',
      schema: { columns: [] },
      createdBy: leaverId,
      rowCount: 7,
    })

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
        file('a-used.csv', now, usedFileId),
        file('b-unused.csv', now),
        file('c-older.csv', new Date(now.getTime() - DAY_MS)),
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
    /** Neither an event nor its fan-out job is tied to the organization by a foreign key. */
    const events = await db
      .delete(organizationWebhookEvent)
      .where(inArray(organizationWebhookEvent.organizationId, organizationIds))
      .returning({ id: organizationWebhookEvent.id })
    for (const event of events)
      await db.delete(outboxEvent).where(sql`${outboxEvent.payload}->>'eventId' = ${event.id}`)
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
      expect(summary.deletesAt).toEqual(
        new Date(summary.retiredAt.getTime() + RETIRED_WORKSPACE_RETENTION_DAYS * DAY_MS)
      )
      /** The member workspace starts with its default agent workflow. */
      expect(counts).toEqual({
        workflow: { pending: 3, moved: 0, deleted: 0 },
        schedule: { pending: 1, moved: 0, deleted: 0 },
        deployment: { pending: 4, moved: 0, deleted: 0 },
        knowledge_base: { pending: 1, moved: 0, deleted: 0 },
        table: { pending: 1, moved: 0, deleted: 0 },
        file: { pending: 3, moved: 0, deleted: 0 },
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

    it('keeps a deployment that is off in the list, and says it is off', async () => {
      const ofAlpha = and(eq(workflow.workspaceId, workspaceId), eq(workflow.name, 'Alpha flow'))
      const [alpha] = await db.select({ id: workflow.id }).from(workflow).where(ofAlpha)
      const activeByType = async () =>
        Object.fromEntries(
          (await listItems('deployment')).data.flatMap((item) =>
            item.kind === 'deployment' ? [[item.deploymentType, item.isActive]] : []
          )
        )
      expect(await activeByType()).toEqual({
        api: true,
        chat: true,
        webhook: true,
        mcp_server: true,
      })

      await db.update(webhook).set({ isActive: false }).where(eq(webhook.workflowId, alpha.id))
      await db.update(chat).set({ isActive: false }).where(eq(chat.workflowId, alpha.id))
      expect(await activeByType()).toMatchObject({ api: true, chat: false, webhook: false })

      /** A chat answers only while its workflow is deployed, whatever its own switch says. */
      await db.update(chat).set({ isActive: true }).where(eq(chat.workflowId, alpha.id))
      await db.update(workflow).set({ isDeployed: false }).where(ofAlpha)
      expect(await activeByType()).toEqual({ chat: false, mcp_server: true })
    })

    it('leaves out triggers the live deployment does not serve', async () => {
      const [alpha] = await db
        .select({ id: workflow.id })
        .from(workflow)
        .where(and(eq(workflow.workspaceId, workspaceId), eq(workflow.name, 'Alpha flow')))
      const [live] = await db
        .select({ id: workflowDeploymentVersion.id })
        .from(workflowDeploymentVersion)
        .where(eq(workflowDeploymentVersion.workflowId, alpha.id))
      const [other] = await db
        .select({ id: workflow.id })
        .from(workflow)
        .where(and(eq(workflow.workspaceId, workspaceId), eq(workflow.name, 'Beta flow')))
      const otherVersionId = generateId()
      await db.insert(workflowDeploymentVersion).values({
        id: otherVersionId,
        workflowId: other.id,
        version: 1,
        isActive: true,
        state: { blocks: {}, edges: [], loops: {}, parallels: {} },
      })
      const trigger = (deploymentVersionId: string, blockId: string | null) => ({
        id: generateId(),
        workflowId: alpha.id,
        deploymentVersionId,
        blockId,
      })
      const hook = { path: `report-${generateId()}`, provider: 'slack', providerConfig: {} }
      const anotherWorkflows = trigger(otherVersionId, 'trigger')
      const withoutBlock = trigger(live.id, null)
      await db.insert(webhook).values([
        { ...anotherWorkflows, ...hook },
        { ...withoutBlock, ...hook },
      ])
      const schedule = { ...trigger(otherVersionId, 'schedule'), triggerType: 'schedule' }
      await db.insert(workflowSchedule).values(schedule)

      const deployments = (await listItems('deployment')).data.map((item) => item.id)
      expect(deployments).toHaveLength(4)
      expect(deployments).not.toContain(anotherWorkflows.id)
      expect(deployments).not.toContain(withoutBlock.id)
      const schedules = (await listItems('schedule')).data.map((item) => item.id)
      expect(schedules).toHaveLength(1)
      expect(schedules).not.toContain(schedule.id)
    })

    it('describes each kind', async () => {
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
    })

    it('never calls a file unused, since a lost use stamp looks the same', async () => {
      const files = await listItems('file')
      expect(files.data.map((item) => [item.name, item.usage, item.lastUsedAt !== null])).toEqual([
        ['a-used.csv', 'used', true],
        ['b-unused.csv', 'not_tracked', false],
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

    it('counts a redeployed or failing schedule as run, and as unused only if its workflow never ran', async () => {
      const [schedule] = (await listItems('schedule')).data
      if (schedule.kind !== 'schedule') throw new Error('not a schedule')
      /** As redeployed: a new row with no times, for a workflow that has run. */
      expect(schedule).toMatchObject({ usage: 'not_tracked', lastUsedAt: null })

      const failedAt = new Date('2026-01-02T03:04:05.000Z')
      const row = eq(workflowSchedule.id, schedule.id)
      await db.update(workflowSchedule).set({ lastFailedAt: failedAt }).where(row)
      expect((await listItems('schedule')).data[0]).toMatchObject({
        usage: 'used',
        lastUsedAt: failedAt.toISOString(),
      })

      const ranAt = new Date('2026-01-03T00:00:00.000Z')
      await db.update(workflowSchedule).set({ lastRanAt: ranAt }).where(row)
      expect((await listItems('schedule')).data[0].lastUsedAt).toBe(ranAt.toISOString())

      await db.update(workflowSchedule).set({ lastRanAt: null, lastFailedAt: null }).where(row)
      await db.update(workflow).set({ runCount: 0 }).where(eq(workflow.id, schedule.workflowId))
      expect((await listItems('schedule')).data[0].usage).toBe('never_used')
    })

    it('does not call a workflow or its schedule unused while a run of it is paused', async () => {
      const usageOf = async (kind: 'workflow' | 'schedule') =>
        (await listItems(kind)).data.find((item) => item.name === 'Beta flow')?.usage
      const [beta] = await db
        .select({ id: workflow.id })
        .from(workflow)
        .where(and(eq(workflow.workspaceId, workspaceId), eq(workflow.name, 'Beta flow')))
      const versionId = generateId()
      await db.update(workflow).set({ isDeployed: true }).where(eq(workflow.id, beta.id))
      await db.insert(workflowDeploymentVersion).values({
        id: versionId,
        workflowId: beta.id,
        version: 1,
        isActive: true,
        state: { blocks: {}, edges: [], loops: {}, parallels: {} },
      })
      await db.insert(workflowSchedule).values({
        id: generateId(),
        workflowId: beta.id,
        deploymentVersionId: versionId,
        blockId: 'schedule',
        triggerType: 'schedule',
      })
      expect([await usageOf('workflow'), await usageOf('schedule')]).toEqual([
        'never_used',
        'never_used',
      ])

      /** A pause leaves the run's log open and the workflow's count and time untouched. */
      const snapshotId = generateId()
      await db.insert(workflowExecutionSnapshots).values({
        id: snapshotId,
        workflowId: beta.id,
        stateHash: snapshotId,
        stateData: { blocks: {}, edges: [], loops: {}, parallels: {} },
      })
      await db.insert(workflowExecutionLogs).values({
        id: generateId(),
        workflowId: beta.id,
        workspaceId,
        executionId: generateId(),
        stateSnapshotId: snapshotId,
        level: 'info',
        status: 'pending',
        trigger: 'api',
        startedAt: new Date(),
      })
      expect([await usageOf('workflow'), await usageOf('schedule')]).toEqual([
        'not_tracked',
        'not_tracked',
      ])
    })

    it('keeps a knowledge base’s use from a document since removed, and never calls one unused', async () => {
      const [base] = (await listItems('knowledge_base')).data
      await db
        .update(document)
        .set({ deletedAt: new Date() })
        .where(eq(document.knowledgeBaseId, base.id))
      expect((await listItems('knowledge_base')).data[0]).toMatchObject({
        documentCount: 0,
        usage: 'used',
        lastUsedAt: base.lastUsedAt,
      })

      await db.delete(document).where(eq(document.knowledgeBaseId, base.id))
      expect((await listItems('knowledge_base')).data[0]).toMatchObject({
        usage: 'not_tracked',
        lastUsedAt: null,
      })
    })

    it('serves both v2 routes to a key and ties a cursor to its workspace and kind', async () => {
      const key = generateOrganizationApiKey()
      await db.insert(organizationApiKey).values({
        id: generateId(),
        organizationId,
        name: 'Report routes',
        keyHash: hashApiKey(key),
        displayKey: 'sim_org_...',
        scopes: ['retired-workspaces:read'],
      })
      const secondWorkspaceId = await memberWorkspaceOf(secondLeaverId)
      await removeMember(secondLeaverId)
      const call = (route: typeof reportRoute, path: string, target = workspaceId) =>
        route(
          new NextRequest(
            `http://localhost:3000/api/v2/organizations/${organizationId}/retired-workspaces/${target}/${path}`,
            { headers: { 'x-api-key': key, 'x-forwarded-for': '127.0.0.1' } }
          ),
          { params: Promise.resolve({ organizationId, workspaceId: target }) }
        )

      const report = await call(reportRoute, 'report')
      expect(report.status).toBe(200)
      expect(await report.json()).toMatchObject({
        data: { workspaceId, memberUserId: leaverId, counts: { file: { pending: 3 } } },
      })

      const first = await call(itemsRoute, 'report/items?kind=file&limit=1')
      expect(first.status).toBe(200)
      const { data, nextCursor } = await first.json()
      expect(data).toMatchObject([{ kind: 'file', name: 'a-used.csv', sizeBytes: 100 }])
      const cursor = encodeURIComponent(nextCursor)
      const second = await call(itemsRoute, `report/items?kind=file&limit=1&cursor=${cursor}`)
      expect((await second.json()).data).toMatchObject([{ name: 'b-unused.csv' }])

      const otherKind = await call(itemsRoute, `report/items?kind=workflow&cursor=${cursor}`)
      expect(otherKind.status).toBe(400)
      const otherWorkspace = await call(
        itemsRoute,
        `report/items?kind=file&cursor=${cursor}`,
        secondWorkspaceId
      )
      expect(otherWorkspace.status).toBe(400)
    })

    it('gives Chat the report for an administrator and refuses an ordinary member', async () => {
      const operations = settingsOperations['organization/workspaces']
      const chatFor = (userId: string): SettingsContext => ({
        scope: 'organization',
        organizationId,
        principal: {
          kind: 'organization_delegated',
          serviceId: 'copilot',
          userIsActing: true,
          subjectUserId: userId,
          organizationId,
          audience: 'sim:settings',
          delegationId: generateId(),
          issuedAt: new Date(Date.now() - 1_000),
          expiresAt: new Date(Date.now() + 60_000),
          resourceScope: { chatId: generateId() },
        },
      })
      await expect(
        operations.retired_report.execute(chatFor(adminId), { workspaceId })
      ).resolves.toMatchObject({ workspace: { id: workspaceId } })
      const page = { workspaceId, kind: 'file', limit: 1 }
      const first = await operations.retired_report_items.execute(chatFor(adminId), page)
      expect(first).toMatchObject({ items: [{ name: 'a-used.csv' }], next: { name: 'a-used.csv' } })
      await expect(
        operations.retired_report_items.execute(chatFor(adminId), {
          ...page,
          after: (first as { next: unknown }).next,
        })
      ).resolves.toMatchObject({ items: [{ name: 'b-unused.csv' }] })

      for (const [name, input] of [
        ['retired_report', { workspaceId }],
        ['retired_report_items', page],
      ] as const) {
        await expect(operations[name].execute(chatFor(colleagueId), input)).rejects.toMatchObject({
          code: 'forbidden',
        })
      }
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
        deletesAt: summary.deletesAt?.toISOString(),
      })
    })

    it('emails owners and admins once for retirements close together, skipping blocked accounts', async () => {
      const secondWorkspaceId = await memberWorkspaceOf(secondLeaverId)
      await removeMember(secondLeaverId)

      const pending = await db
        .select({
          id: outboxEvent.id,
          payload: outboxEvent.payload,
          availableAt: outboxEvent.availableAt,
        })
        .from(outboxEvent)
        .where(noticeOfOrganization())
      expect(pending).toHaveLength(1)
      expect((pending[0].payload as RetiredWorkspaceNoticePayload).workspaceIds).toEqual([
        workspaceId,
        secondWorkspaceId,
      ])
      expect(pending[0].availableAt.getTime()).toBeGreaterThan(
        Date.now() + RETIRED_WORKSPACE_NOTICE_DELAY_MS / 2
      )

      expect(await runNotice(pending[0].id)).toBe('completed')
      expect(sentTo().sort()).toEqual([emailOf(ownerId), emailOf(adminId)].sort())
      const [{ html }] = emailMailerMockFns.mockSendEmail.mock.calls[0] as [{ html: string }]
      expect(html).toContain(`report=${workspaceId}`)
      expect(html).toContain(`report=${secondWorkspaceId}`)
    })

    it('lets a removal commit while another transaction holds the pending notice', async () => {
      await memberWorkspaceOf(secondLeaverId)
      const held = createDeferred<void>()
      const release = createDeferred<void>()
      const holder = db.transaction(async (tx) => {
        await tx.select().from(outboxEvent).where(noticeOfOrganization()).for('update')
        held.resolve()
        await release.promise
      })
      await held.promise
      try {
        await removeMember(secondLeaverId)
      } finally {
        release.resolve()
        await holder
      }
      expect(await notices()).toHaveLength(2)
    })

    it.each([
      ['is still waiting after its window', { createdAt: sql`now() - interval '11 minutes'` }],
      ['is waiting to retry a run that reached no one', { attempts: 1 }],
    ])('starts another notice when the pending one %s', async (_why, state) => {
      const [first] = await notices()
      await db.update(outboxEvent).set(state).where(eq(outboxEvent.id, first.id))
      const secondWorkspaceId = await memberWorkspaceOf(secondLeaverId)
      await removeMember(secondLeaverId)
      const listed = await db
        .select({ id: outboxEvent.id, payload: outboxEvent.payload })
        .from(outboxEvent)
        .where(noticeOfOrganization())
      const idsOf = (match: (id: string) => boolean) =>
        listed
          .filter((row) => match(row.id))
          .map((row) => (row.payload as RetiredWorkspaceNoticePayload).workspaceIds)
      expect(idsOf((id) => id === first.id)).toEqual([[workspaceId]])
      expect(idsOf((id) => id !== first.id)).toEqual([[secondWorkspaceId]])
    })

    it('resumes at the recipient whose send failed, gives up on them, and reaches the next', async () => {
      await db.update(member).set({ role: 'admin' }).where(eq(member.userId, colleagueId))
      const recipients = await db
        .select({ email: user.email })
        .from(member)
        .innerJoin(user, eq(user.id, member.userId))
        .where(
          and(
            eq(member.organizationId, organizationId),
            inArray(member.userId, [ownerId, adminId, colleagueId])
          )
        )
        .orderBy(asc(member.id))
      const [first, failing, last] = recipients.map((row) => row.email)
      emailMailerMockFns.mockSendEmail.mockImplementation(async ({ to }: { to: string }) =>
        to === failing
          ? { success: false, message: 'mailbox down' }
          : { success: true, message: '' }
      )
      const [{ id }] = await notices()
      await db.update(outboxEvent).set({ maxAttempts: 2 }).where(eq(outboxEvent.id, id))

      expect(await runNotice(id)).toBe('pending')
      expect(sentTo()).toEqual([first, failing])
      expect(await runNotice(id)).toBe('pending')
      expect(sentTo()).toEqual([first, failing, failing])
      expect(await runNotice(id)).toBe('completed')
      expect(sentTo()).toEqual([first, failing, failing, last])
    })

    it('sends nothing for a workspace restored before the notice goes out', async () => {
      await db
        .insert(member)
        .values({ id: generateId(), userId: leaverId, organizationId, role: 'member' })
      expect(await restoreMemberWorkspace({ organizationId, userId: leaverId })).toBe(true)
      const [{ id }] = await notices()
      expect(await runNotice(id)).toBe('completed')
      expect(emailMailerMockFns.mockSendEmail).not.toHaveBeenCalled()
    })
  })

  describe('what became of the items', () => {
    const DELETED_COUNTS = {
      workflow: 3,
      schedule: 1,
      deployment: 4,
      knowledge_base: 1,
      table: 1,
      file: 3,
    }
    const outcomes = () =>
      db
        .select()
        .from(retiredWorkspaceItemOutcome)
        .where(eq(retiredWorkspaceItemOutcome.sourceWorkspaceId, workspaceId))

    /** Records a live item as moved to `targetId`: stands in for a move, which nothing writes yet. */
    async function recordMoved(item: RetiredWorkspaceItem, targetId: string) {
      const [{ retiredAt }] = await db
        .select({ retiredAt: workspace.retiredAt })
        .from(workspace)
        .where(eq(workspace.id, workspaceId))
      if (!retiredAt) throw new Error('not retired')
      await db.insert(retiredWorkspaceItemOutcome).values({
        id: generateId(),
        organizationId,
        sourceWorkspaceId: workspaceId,
        retiredAt,
        itemKind: item.kind,
        itemId: item.id,
        itemName: item.name,
        itemCreatedAt: new Date(item.createdAt),
        itemUsage: item.usage,
        details: { sizeBytes: 100, contentType: 'text/csv' },
        outcome: 'moved',
        targetWorkspaceId: targetId,
        actorKind: 'user',
        actorId: ownerId,
      })
    }

    const moveFile = (id: string, to: string) =>
      db.update(workspaceFiles).set({ workspaceId: to }).where(eq(workspaceFiles.id, id))

    async function allItems() {
      const pages = await Promise.all(
        RETIRED_WORKSPACE_REPORT_KINDS.map(async (kind) => (await listItems(kind)).data)
      )
      return pages.flat()
    }

    /** The counts of the report equal what its pages list. */
    async function expectCountsToMatchPages() {
      const { counts } = await readReport()
      const items = await allItems()
      for (const kind of RETIRED_WORKSPACE_REPORT_KINDS) {
        for (const status of ['pending', 'moved', 'deleted'] as const) {
          expect(counts[kind][status]).toBe(
            items.filter((item) => item.kind === kind && item.status === status).length
          )
        }
      }
      return counts
    }

    /** Ids the administrators' list shows in a group. */
    const inGroup = async (status: 'retired' | 'deleted') =>
      (
        await listOrganizationWorkspaces.execute({
          principal: session(ownerId),
          input: { organizationId, status, sortBy: 'retiredAt', sortOrder: 'asc', limit: 50 },
        })
      ).data.map((row) => row.id)

    const deleteNow = () =>
      deleteRetiredWorkspace.execute({
        principal: session(ownerId),
        input: { organizationId, workspaceId },
      })

    beforeEach(async () => {
      await seedItems()
      await removeMember(leaverId)
    })

    it('reports the same items before and after the archive, and a cursor carries across it', async () => {
      const before = await allItems()
      expect(before.every((item) => item.status === 'pending')).toBe(true)
      const first = await listItems('file', { limit: 1 })
      const firstDeployments = await listItems('deployment', { limit: 2 })

      await deleteNow()

      const { workspace: summary } = await readReport()
      expect(summary.deletedAt).toBeInstanceOf(Date)
      expect(await allItems()).toEqual(
        before.map((item) => ({ ...item, status: 'deleted', deletesAt: null }))
      )
      const rest = await listItems('file', { cursorKeys: first.nextCursorKeys ?? undefined })
      expect(rest.data.map((item) => item.name)).toEqual(['b-unused.csv', 'c-older.csv'])
      const restDeployments = await listItems('deployment', {
        cursorKeys: firstDeployments.nextCursorKeys ?? undefined,
      })
      expect(
        [...firstDeployments.data, ...restDeployments.data].map((item) => item.id).sort()
      ).toEqual(before.flatMap((item) => (item.kind === 'deployment' ? [item.id] : [])).sort())
      expect((await expectCountsToMatchPages()).deployment.deleted).toBe(4)
    })

    it('keeps listing from the record once the source rows are purged', async () => {
      await deleteNow()
      const recorded = await allItems()
      await db.delete(workflow).where(eq(workflow.workspaceId, workspaceId))
      await db.delete(knowledgeBase).where(eq(knowledgeBase.workspaceId, workspaceId))
      await db.delete(workspaceFiles).where(eq(workspaceFiles.workspaceId, workspaceId))
      expect(await allItems()).toEqual(recorded)
    })

    it('records no webhook path or chat secret', async () => {
      await db.update(chat).set({ password: 'chat-secret' }).where(eq(chat.title, 'Support chat'))
      const [hook] = await db
        .select({ path: webhook.path })
        .from(webhook)
        .innerJoin(workflow, eq(workflow.id, webhook.workflowId))
        .where(eq(workflow.workspaceId, workspaceId))
      await deleteNow()
      const record = JSON.stringify(await outcomes())
      expect(record).toContain('slack')
      expect(record).not.toContain(hook.path)
      expect(record).not.toContain('chat-secret')
    })

    it('lists a moved item with its destination before and after the archive, and counts it once', async () => {
      const targetId = await memberWorkspaceOf(colleagueId)
      const [target] = await db
        .select({ name: workspace.name })
        .from(workspace)
        .where(eq(workspace.id, targetId))
      const [file] = (await listItems('file')).data
      await recordMoved(file, targetId)
      const moved = { status: 'moved', movedTo: { workspaceId: targetId, name: target.name } }

      /** Recorded while its row is still here, and once it has left. */
      expect((await listItems('file')).data[0]).toMatchObject({ id: file.id, ...moved })
      expect((await expectCountsToMatchPages()).file).toEqual({ pending: 2, moved: 1, deleted: 0 })
      await moveFile(file.id, targetId)
      expect((await listItems('file')).data[0]).toMatchObject({ id: file.id, ...moved })

      await deleteNow()
      expect((await listItems('file')).data[0]).toMatchObject({ id: file.id, ...moved })
      expect((await expectCountsToMatchPages()).file).toEqual({ pending: 0, moved: 1, deleted: 2 })
    })

    it('does not name a destination that is no longer in the organization', async () => {
      const targetId = generateId()
      await db.insert(project).values({
        id: targetId,
        name: 'Elsewhere',
        ownerId: otherOwnerId,
        organizationId: otherOrganizationId,
      })
      await db.insert(workspace).values({
        id: targetId,
        name: 'Elsewhere',
        ownerId: otherOwnerId,
        projectId: targetId,
        organizationId: otherOrganizationId,
        billedAccountUserId: otherOwnerId,
        workspaceMode: 'organization',
      })
      const [file] = (await listItems('file')).data
      await recordMoved(file, targetId)
      expect((await listItems('file')).data[0]).toMatchObject({ status: 'moved', movedTo: null })
    })

    it('does not name a destination that has since been deleted', async () => {
      const targetId = await memberWorkspaceOf(colleagueId)
      const [file] = (await listItems('file')).data
      await recordMoved(file, targetId)
      await db.update(workspace).set({ archivedAt: new Date() }).where(eq(workspace.id, targetId))
      expect((await listItems('file')).data[0]).toMatchObject({ status: 'moved', movedTo: null })
    })

    it('keeps a moved outcome when the item is still in the workspace at the archive', async () => {
      const [file] = (await listItems('file')).data
      await recordMoved(file, await memberWorkspaceOf(colleagueId))
      await deleteNow()
      expect((await expectCountsToMatchPages()).file).toEqual({ pending: 0, moved: 1, deleted: 2 })
    })

    it('starts a new record when the member returns, takes an item back, and leaves again', async () => {
      const targetId = await memberWorkspaceOf(colleagueId)
      const [file] = (await listItems('file')).data
      await recordMoved(file, targetId)
      await moveFile(file.id, targetId)

      await db
        .insert(member)
        .values({ id: generateId(), userId: leaverId, organizationId, role: 'member' })
      expect(await restoreMemberWorkspace({ organizationId, userId: leaverId })).toBe(true)
      await moveFile(file.id, workspaceId)
      await removeMember(leaverId)

      expect((await listItems('file')).data[0]).toMatchObject({ id: file.id, status: 'pending' })
      await deleteNow()
      expect((await listItems('file')).data[0]).toMatchObject({ id: file.id, status: 'deleted' })
      expect((await expectCountsToMatchPages()).file).toEqual({ pending: 0, moved: 0, deleted: 3 })
      const ofFile = (await outcomes()).filter((row) => row.itemId === file.id)
      expect(ofFile.map((row) => row.outcome).sort()).toEqual(['deleted', 'moved'])
    })

    it('sends the counts once, and records nothing more when the archive runs again', async () => {
      await db.insert(organizationWebhookEndpoint).values({
        id: generateId(),
        organizationId,
        url: 'https://hooks.example.test/sim',
        eventTypes: ['workspace.retired_items.deleted'],
        encryptedSecret: 'not-read-by-these-tests',
      })
      await deleteNow()
      const recorded = await outcomes()
      await archiveWorkspace(workspaceId, { requestId: 'again', actor: { kind: 'system' } })
      expect(await outcomes()).toHaveLength(recorded.length)
      const events = await db
        .select({ payload: organizationWebhookEvent.payload })
        .from(organizationWebhookEvent)
        .where(eq(organizationWebhookEvent.organizationId, organizationId))
      expect(events.map((event) => (event.payload as { data: unknown }).data)).toEqual([
        { workspaceId, counts: DELETED_COUNTS },
      ])
    })

    it('records nothing when a workspace restored to its member is deleted later', async () => {
      await db
        .insert(member)
        .values({ id: generateId(), userId: leaverId, organizationId, role: 'member' })
      expect(await restoreMemberWorkspace({ organizationId, userId: leaverId })).toBe(true)
      await archiveWorkspace(workspaceId, { requestId: 'restored', actor: { kind: 'system' } })
      expect(await outcomes()).toHaveLength(0)
      expect(await inGroup('deleted')).toEqual([])
    })

    it('lists a deleted workspace only in the Deleted group', async () => {
      expect(await inGroup('retired')).toEqual([workspaceId])
      expect(await inGroup('deleted')).toEqual([])
      await deleteNow()
      expect(await inGroup('retired')).toEqual([])
      expect(await inGroup('deleted')).toEqual([workspaceId])
    })

    /** So that route never archives a retired workspace, and its actor is never recorded here. */
    it('cannot be deleted through the workspace route, which sees it as read-only', async () => {
      authState.userId = ownerId
      const response = await deleteWorkspaceRoute(
        new NextRequest(`http://localhost:3000/api/workspaces/${workspaceId}`, {
          method: 'DELETE',
          body: '{}',
        }),
        { params: Promise.resolve({ id: workspaceId }) }
      )
      expect(response.status).toBe(403)
      expect(await outcomes()).toHaveLength(0)
    })

    it.each<[string, 'user' | 'system', () => Promise<unknown>]>([
      ['an administrator deleting it', 'user', deleteNow],
      [
        'the daily sweep',
        'system',
        async () => {
          await db
            .update(workspace)
            .set({ retiredAt: new Date(Date.now() - 91 * DAY_MS) })
            .where(eq(workspace.id, workspaceId))
          await archiveExpiredRetiredWorkspaces()
        },
      ],
      [
        'its Project being archived',
        'user',
        async () => {
          const [{ projectId }] = await db
            .select({ projectId: workspace.projectId })
            .from(workspace)
            .where(eq(workspace.id, workspaceId))
          await archiveProject.execute({ principal: session(ownerId), input: { projectId } })
        },
      ],
      ['its owner being banned', 'system', () => disableUserResources(ownerId)],
    ])('names who deleted it: %s', async (_path, actorKind, archive) => {
      await archive()
      const rows = await outcomes()
      expect(rows).toHaveLength(13)
      for (const row of rows) {
        expect(row).toMatchObject({ actorKind, actorId: actorKind === 'user' ? ownerId : null })
      }
    })
  })

  it('answers not found for a workspace that is not retired or in another organization', async () => {
    await expect(readReport()).rejects.toMatchObject({ code: 'not_found' })

    await removeMember(leaverId)
    await expect(readReport()).resolves.toBeDefined()
    await expect(
      readRetiredWorkspaceReport.execute({
        principal: session(otherOwnerId),
        input: { organizationId: otherOrganizationId, workspaceId },
      })
    ).rejects.toMatchObject({ code: 'not_found' })
  })
})
