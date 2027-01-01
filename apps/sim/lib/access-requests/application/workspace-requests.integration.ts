/**
 * Requests for a workspace against real Postgres (SIM-2089): who can ask, how several people share
 * one entry, and what each approval gives a scheduled run and the people who asked.
 */

import { readFile } from 'node:fs/promises'
import type { WorkflowExecutionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  accessGrant,
  member,
  organization,
  outboxEvent,
  permissionAccessRequest,
  permissionGroup,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@sim/audit', async (original) => ({
  ...(await original<typeof import('@sim/audit')>()),
  recordAudit: vi.fn(),
}))

import { createAccessGrant, getAccessGrant } from '@/lib/access-grants/application/use-cases'
import { ACCESS_GRANT_NAME_MAX_LENGTH } from '@/lib/access-grants/constants'
import {
  cancelAccessRequest,
  createAccessRequest,
  discoverAccessRequests,
  listMyAccessRequests,
  listOrganizationAccessRequests,
} from '@/lib/access-requests/application/requests'
import {
  previewAccessRequest,
  resolveAccessRequest,
} from '@/lib/access-requests/application/review'
import { ACCESS_REQUEST_MAX_JOINED } from '@/lib/access-requests/constants'
import {
  PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
  PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
  PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT,
} from '@/lib/access-requests/notification-events'
import { permissionAccessRequestOutboxHandlers } from '@/lib/access-requests/notifications'
import type { AccessRequestedFor } from '@/lib/access-requests/requested-for'
import type {
  AccessRequestApplyOutcome,
  AccessRequestGrantPlace,
} from '@/lib/access-requests/schemas'
import { assertPermissionsAllowed } from '@/lib/permission-groups/permission-check'
import type { ExecutionContext } from '@/executor/types'

const WORKSPACE_ONLY_REQUESTS_MIGRATION = new URL(
  '../../../../../packages/db/migrations/0553_workspace_only_requests.sql',
  import.meta.url
)
const organizationId = generateId()
const workspaceId = generateId()
const otherWorkspaceId = generateId()
const lockedWorkspaceId = generateId()
const adminId = generateId()
const memberId = generateId()
const peerId = generateId()
const viewerId = generateId()
const outsiderId = generateId()
const people = [adminId, memberId, peerId, viewerId, outsiderId]
const workspaces = [workspaceId, otherWorkspaceId, lockedWorkspaceId]

const SCHEDULE = { kind: 'integration', id: 'schedule' } as const
const SLACK = { kind: 'integration', id: 'slack_v2' } as const
const TABLES = { kind: 'feature', configKey: 'hideTablesTab' } as const
type AskableTarget = typeof SCHEDULE | typeof SLACK | typeof TABLES | { kind: 'tool'; id: string }
const REFUSED = /not allowed|isn.t allowed|not available/i

const session = (userId: string) => createSessionPrincipal({ userId })
const admin = session(adminId)
const at = (id: string) => ({ kind: 'workspace', workspaceId: id }) as const

const ask = async (
  userId: string,
  target: AskableTarget,
  options: { requestedFor?: AccessRequestedFor; reason?: string; in?: string } = {}
) =>
  (
    await createAccessRequest.execute({
      principal: session(userId),
      input: {
        scope: at(options.in ?? workspaceId),
        target,
        reason: options.reason ?? '',
        requestedFor: options.requestedFor,
      },
    })
  ).request

const review = (
  requestId: string,
  outcome?: AccessRequestApplyOutcome,
  appliesIn?: AccessRequestGrantPlace
) =>
  previewAccessRequest.execute({
    principal: admin,
    input: { organizationId, requestId, outcome, appliesIn },
  })

async function approve(
  requestId: string,
  outcome: AccessRequestApplyOutcome,
  options: { appliesIn?: AccessRequestGrantPlace; note?: string } = {}
) {
  const { fingerprint } = await review(requestId, outcome, options.appliesIn)
  return resolveAccessRequest.execute({
    principal: admin,
    input: {
      organizationId,
      requestId,
      decision: { action: 'apply', expectedFingerprint: fingerprint, outcome, ...options },
    },
  })
}

async function choicesFor(
  userId: string,
  target: typeof SCHEDULE | typeof SLACK | typeof TABLES,
  inWorkspace = workspaceId
) {
  const targetKey =
    target.kind === 'feature' ? `feature:${target.configKey}` : `integration:${target.id}`
  const { entries } = await discoverAccessRequests.execute({
    principal: session(userId),
    input: { ...at(inWorkspace), targetKey, limit: 1, offset: 0 },
  })
  return entries[0]
}

const mine = async (userId: string) =>
  (
    await listMyAccessRequests.execute({
      principal: session(userId),
      input: { scope: at(workspaceId), limit: 25, offset: 0 },
    })
  ).requests

const inbox = (search?: string) =>
  listOrganizationAccessRequests.execute({
    principal: admin,
    input: { organizationId, status: 'pending', limit: 25, offset: 0, search },
  })

const workspaceGrants = () =>
  db
    .select()
    .from(accessGrant)
    .where(
      and(eq(accessGrant.organizationId, organizationId), eq(accessGrant.audience, 'workspaces'))
    )

/** Sends the administrator the email a filed request queues. */
async function notifyAdmin(requestId: string) {
  emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
  emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
  await permissionAccessRequestOutboxHandlers[PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT](
    { requestId, recipientUserId: adminId },
    {
      eventId: generateId(),
      eventType: PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT,
      attempts: 0,
      maxAttempts: 10,
      signal: new AbortController().signal,
      checkpointPayload: async () => {},
    }
  )
}

function run(blockType: string, inWorkspace = workspaceId) {
  const principal: WorkflowExecutionPrincipal = {
    kind: 'system',
    serviceId: 'schedule',
    workspaceId: inWorkspace,
    workflowId: generateId(),
  }
  const ctx: Partial<ExecutionContext> = {
    workspaceId: inWorkspace,
    userId: adminId,
    principal,
    metadata: { duration: 0 },
  }
  return assertPermissionsAllowed({
    userId: adminId,
    workspaceId: inWorkspace,
    blockType,
    ctx: ctx as ExecutionContext,
  })
}
/** Someone running a workflow themselves. */
function useBlock(userId: string, blockType: string, inWorkspace = workspaceId) {
  const ctx: Partial<ExecutionContext> = {
    workspaceId: inWorkspace,
    userId,
    principal: session(userId),
    metadata: { duration: 0 },
  }
  return assertPermissionsAllowed({
    userId,
    workspaceId: inWorkspace,
    blockType,
    ctx: ctx as ExecutionContext,
  })
}

describe('requests for a workspace', () => {
  beforeAll(async () => {
    const now = new Date()
    const names = ['Admin', 'Antti', 'Dana', 'Vera', 'Otto']
    await db.insert(user).values(
      people.map((id, index) => ({
        id,
        name: names[index],
        email: `${id}@workspace-requests.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values({
      id: organizationId,
      name: 'Workspace requests fixture',
      slug: organizationId,
      createdAt: now,
      updatedAt: now,
    })
    await db.insert(member).values(
      [adminId, memberId, peerId, viewerId].map((userId) => ({
        id: generateId(),
        userId,
        organizationId,
        role: userId === adminId ? 'owner' : 'member',
        createdAt: now,
      }))
    )
    await insertWorkspaceFixture(
      db,
      workspaces.map((id) => ({
        id,
        name: 'Finance',
        ownerId: adminId,
        billedAccountUserId: adminId,
        organizationId,
        workspaceMode: 'organization' as const,
      }))
    )
    await db.insert(permissions).values(
      [memberId, peerId, viewerId, outsiderId].flatMap((userId) =>
        workspaces.map((entityId) => ({
          id: generateId(),
          userId,
          entityType: 'workspace',
          entityId,
          permissionType: userId === viewerId ? ('read' as const) : ('write' as const),
        }))
      )
    )
    const config = { allowedIntegrations: ['agent'], hideTablesTab: true }
    const lockedGroupId = generateId()
    await db.insert(permissionGroup).values([
      {
        id: generateId(),
        organizationId,
        name: 'Basic',
        createdBy: adminId,
        isDefault: true,
        config,
      },
      {
        id: lockedGroupId,
        organizationId,
        name: 'Locked',
        createdBy: adminId,
        isDefault: false,
        config: { ...config, deniedAccessRequests: ['integration:slack_v2'] },
      },
    ])
    await db.execute(sql`
      INSERT INTO permission_group_workspace (id, permission_group_id, workspace_id, organization_id)
      VALUES (${generateId()}, ${lockedGroupId}, ${lockedWorkspaceId}, ${organizationId})
    `)
  })

  afterEach(async () => {
    const requests = await db
      .delete(permissionAccessRequest)
      .where(eq(permissionAccessRequest.organizationId, organizationId))
      .returning({ id: permissionAccessRequest.id })
    if (requests.length > 0)
      await db.delete(outboxEvent).where(
        inArray(
          sql`${outboxEvent.payload}->>'requestId'`,
          requests.map(({ id }) => id)
        )
      )
    await db.delete(accessGrant).where(eq(accessGrant.organizationId, organizationId))
  })

  afterAll(async () => {
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaces))
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, people))
  })

  it('makes two people asking for one workspace one entry, decided once for both', async () => {
    await expect(run('schedule')).rejects.toThrow(REFUSED)
    const first = await ask(memberId, SCHEDULE, { reason: 'Nightly close' })
    expect(first).toMatchObject({ requestedFor: 'workspace', status: 'pending' })
    expect((await choicesFor(peerId, SCHEDULE)).choices).toMatchObject([
      {
        requestedFor: 'workspace',
        state: 'requestable',
        pendingRequestId: null,
        openEntry: { requestedBy: 'Antti' },
      },
    ])
    /** Who asked is only for someone who could join them. */
    expect((await choicesFor(viewerId, SCHEDULE)).choices).toMatchObject([
      { requestedFor: 'workspace', state: 'unavailable', openEntry: null },
    ])
    const second = await ask(peerId, SCHEDULE)
    expect(second.id).not.toBe(first.id)

    const list = await inbox()
    expect(list).toMatchObject({ total: 1, hasMore: false })
    expect(list.requests[0].requesters).toMatchObject([
      { id: memberId, reason: 'Nightly close' },
      { id: peerId, reason: '' },
    ])
    expect((await inbox('Dana')).total).toBe(1)
    expect((await inbox('Vera')).total).toBe(0)
    /** Each person's own view names only them. */
    expect((await mine(peerId))[0].requesters).toMatchObject([{ id: peerId }])

    const notices = await db
      .select({ payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.eventType, PERMISSION_ACCESS_REQUEST_CREATED_EVENT),
          inArray(sql`${outboxEvent.payload}->>'requestId'`, [first.id, second.id])
        )
      )
    expect(notices).toEqual([{ payload: { requestId: first.id } }])

    const { decided } = await approve(second.id, 'workspace_grant', { note: 'Enjoy' })
    expect(decided.map(({ request }) => [request.id, request.status, request.grantedFor])).toEqual([
      [first.id, 'fulfilled', 'workspace'],
      [second.id, 'fulfilled', 'workspace'],
    ])
    expect(await mine(memberId)).toMatchObject([{ status: 'fulfilled', decisionReason: 'Enjoy' }])
    await expect(run('schedule')).resolves.toBeUndefined()
    await expect(run('schedule', otherWorkspaceId)).rejects.toThrow(REFUSED)
    expect(await workspaceGrants()).toMatchObject([{ fromRequests: true }])
  })

  it('adds later approvals to the same grant, and never to one an administrator made', async () => {
    const adminGrant = await createAccessGrant.execute({
      principal: admin,
      input: {
        organizationId,
        name: 'By hand',
        reason: 'Fixture',
        audience: 'workspaces',
        workspaceIds: [workspaceId],
        items: ['feature:hideTablesTab'],
      },
    })
    await approve((await ask(memberId, SCHEDULE)).id, 'workspace_grant')
    await approve((await ask(memberId, SLACK, { requestedFor: 'workspace' })).id, 'workspace_grant')
    const grants = await workspaceGrants()
    expect(grants).toHaveLength(2)
    expect(grants.find(({ id }) => id === adminGrant.id)).toMatchObject({ fromRequests: false })
    await expect(run('schedule')).resolves.toBeUndefined()
    await expect(run('slack_v2')).resolves.toBeUndefined()
  })

  it('keeps an entry open until its last requester withdraws', async () => {
    const first = await ask(memberId, SCHEDULE)
    const second = await ask(peerId, SCHEDULE)
    const cancel = (userId: string, requestId: string) =>
      cancelAccessRequest.execute({
        principal: session(userId),
        input: { scope: at(workspaceId), requestId },
      })
    await cancel(memberId, first.id)
    expect((await inbox()).requests).toMatchObject([
      { id: second.id, requesters: [{ id: peerId }] },
    ])
    await cancel(peerId, second.id)
    expect((await inbox()).total).toBe(0)
  })

  it('emails administrators about whoever joined when the first person withdraws before the email', async () => {
    const first = await ask(memberId, SCHEDULE)
    const second = await ask(peerId, SCHEDULE)
    await cancelAccessRequest.execute({
      principal: session(memberId),
      input: { scope: at(workspaceId), requestId: first.id },
    })
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
    const context = {
      eventId: generateId(),
      eventType: PERMISSION_ACCESS_REQUEST_CREATED_EVENT,
      attempts: 0,
      maxAttempts: 10,
      signal: new AbortController().signal,
      checkpointPayload: async () => {},
    }
    await permissionAccessRequestOutboxHandlers[PERMISSION_ACCESS_REQUEST_CREATED_EVENT](
      { requestId: first.id },
      context
    )
    const deliveries = await db
      .select({ payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(
        and(
          eq(outboxEvent.eventType, PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT),
          eq(sql`${outboxEvent.payload}->>'requestId'`, first.id)
        )
      )
    expect(deliveries).toEqual([{ payload: { requestId: first.id, recipientUserId: adminId } }])
    await permissionAccessRequestOutboxHandlers[PERMISSION_ACCESS_REQUEST_NOTIFY_ADMIN_EVENT](
      deliveries[0].payload,
      context
    )
    expect(emailMailerMockFns.mockSendEmail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        to: `${adminId}@workspace-requests.test`,
        html: expect.stringContaining(second.id),
      })
    )
  })

  it('still emails administrators about someone who joined after the first person withdrew', async () => {
    const first = await ask(memberId, SCHEDULE)
    const second = await ask(peerId, SCHEDULE)
    const withdraw = (userId: string, requestId: string) =>
      cancelAccessRequest.execute({
        principal: session(userId),
        input: { scope: at(workspaceId), requestId },
      })
    await withdraw(memberId, first.id)
    const third = await ask(outsiderId, SCHEDULE)
    await withdraw(peerId, second.id)
    await notifyAdmin(first.id)
    expect(emailMailerMockFns.mockSendEmail).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({ html: expect.stringContaining(third.id) })
    )
  })

  it('links the email about an “every workspace” request where someone who left its workspace can open it', async () => {
    const request = await ask(memberId, SLACK, { requestedFor: 'requester_everywhere' })
    await approve(request.id, 'grant')
    const access = and(eq(permissions.userId, memberId), eq(permissions.entityId, workspaceId))
    const [permission] = await db.delete(permissions).where(access).returning()
    try {
      emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
      emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
      await permissionAccessRequestOutboxHandlers[PERMISSION_ACCESS_REQUEST_DECIDED_EVENT](
        { requestId: request.id },
        {
          eventId: generateId(),
          eventType: PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
          attempts: 0,
          maxAttempts: 10,
          signal: new AbortController().signal,
          checkpointPayload: async () => {},
        }
      )
      const [[{ html }]] = emailMailerMockFns.mockSendEmail.mock.calls
      expect(html).toContain('/access-requests?')
      expect(html).not.toContain(`/workspace/${workspaceId}`)
    } finally {
      await db.insert(permissions).values(permission)
    }
  })

  /** Copies `requestId` for `count` new people, who hold nothing in the workspace. */
  async function crowdInto(requestId: string, count: number) {
    const people = Array.from({ length: count }, () => generateId())
    const now = new Date()
    await db.insert(user).values(
      people.map((id) => ({
        id,
        name: 'Crowd',
        email: `${id}@workspace-requests.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    const [row] = await db
      .select()
      .from(permissionAccessRequest)
      .where(eq(permissionAccessRequest.id, requestId))
    await db.insert(permissionAccessRequest).values(
      people.map((requesterId) => ({
        ...row,
        id: generateId(),
        requesterId,
        membershipId: `gone:${requesterId}`,
      }))
    )
    return people
  }

  it('refuses one more person than a single decision can settle', async () => {
    const first = await ask(memberId, SCHEDULE)
    const crowd = await crowdInto(first.id, ACCESS_REQUEST_MAX_JOINED - 1)
    try {
      await expect(ask(peerId, SCHEDULE)).rejects.toMatchObject({
        code: 'conflict',
        message: expect.stringContaining('already asking for this'),
      })
    } finally {
      await db.delete(user).where(inArray(user.id, crowd))
    }
  })

  it('emails about the one person left when everyone who joined before them lost access', async () => {
    const first = await ask(memberId, SCHEDULE)
    const crowd = await crowdInto(first.id, ACCESS_REQUEST_MAX_JOINED - 2)
    try {
      const last = await ask(peerId, SCHEDULE)
      await cancelAccessRequest.execute({
        principal: session(memberId),
        input: { scope: at(workspaceId), requestId: first.id },
      })
      await notifyAdmin(first.id)
      expect(emailMailerMockFns.mockSendEmail).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ html: expect.stringContaining(last.id) })
      )
    } finally {
      await db.delete(user).where(inArray(user.id, crowd))
    }
  })

  it('names the grant within the limit however long the workspace’s name is', async () => {
    const request = await ask(memberId, SCHEDULE)
    await db
      .update(workspace)
      .set({ name: 'F'.repeat(200) })
      .where(eq(workspace.id, workspaceId))
    try {
      await approve(request.id, 'workspace_grant')
    } finally {
      await db.update(workspace).set({ name: 'Finance' }).where(eq(workspace.id, workspaceId))
    }
    const [grant] = await workspaceGrants()
    expect(grant.name).toHaveLength(ACCESS_GRANT_NAME_MAX_LENGTH)
  })

  it('declines everyone who joined', async () => {
    const first = await ask(memberId, SCHEDULE)
    const second = await ask(peerId, SCHEDULE)
    await resolveAccessRequest.execute({
      principal: admin,
      input: {
        organizationId,
        requestId: first.id,
        decision: { action: 'decline', reason: 'Not yet' },
      },
    })
    for (const [userId, id] of [
      [memberId, first.id],
      [peerId, second.id],
    ])
      expect(await mine(userId)).toMatchObject([
        { id, status: 'declined', decisionReason: 'Not yet' },
      ])
  })

  it('gives each person who asked their own grant when the approver chooses people', async () => {
    const first = await ask(memberId, SLACK, { requestedFor: 'workspace' })
    const second = await ask(peerId, SLACK, { requestedFor: 'workspace' })
    const { decided } = await approve(first.id, 'grant')
    expect(decided.map(({ request }) => [request.id, request.grantedFor])).toEqual([
      [first.id, 'requester'],
      [second.id, 'requester'],
    ])
    const grants = await db
      .select({ personalUserId: accessGrant.personalUserId })
      .from(accessGrant)
      .where(eq(accessGrant.organizationId, organizationId))
    expect(grants.map(({ personalUserId }) => personalUserId).sort()).toEqual(
      [memberId, peerId].sort()
    )
    await expect(useBlock(memberId, 'slack_v2')).resolves.toBeUndefined()
    await expect(useBlock(peerId, 'slack_v2')).resolves.toBeUndefined()
    await expect(run('slack_v2')).rejects.toThrow(REFUSED)
  })

  it('leaves someone’s own request alone when the workspace’s is approved', async () => {
    const own = await ask(viewerId, SLACK)
    expect(own.requestedFor).toBe('requester')
    await approve((await ask(memberId, SLACK, { requestedFor: 'workspace' })).id, 'workspace_grant')
    expect(
      await db
        .select({
          status: permissionAccessRequest.status,
          requestedFor: permissionAccessRequest.requestedFor,
        })
        .from(permissionAccessRequest)
        .where(eq(permissionAccessRequest.id, own.id))
    ).toEqual([{ status: 'pending', requestedFor: 'requester' }])
  })

  it('keeps an “every workspace” request when asked again from one that allows the item', async () => {
    const request = await ask(memberId, SLACK, { requestedFor: 'requester_everywhere' })
    const openGroupId = generateId()
    await db.insert(permissionGroup).values({
      id: openGroupId,
      organizationId,
      name: 'Open',
      createdBy: adminId,
      isDefault: false,
      config: { allowedIntegrations: null },
    })
    await db.execute(sql`
      INSERT INTO permission_group_workspace (id, permission_group_id, workspace_id, organization_id)
      VALUES (${generateId()}, ${openGroupId}, ${otherWorkspaceId}, ${organizationId})
    `)
    try {
      const again = await ask(memberId, SLACK, {
        requestedFor: 'requester_everywhere',
        in: otherWorkspaceId,
      })
      expect(again).toMatchObject({ id: request.id, status: 'pending' })
    } finally {
      await db.delete(permissionGroup).where(eq(permissionGroup.id, openGroupId))
    }
  })

  it('replaces an “every workspace” request once another group governs where it was filed', async () => {
    const forMe = { requestedFor: 'requester_everywhere' } as const
    const request = await ask(memberId, SLACK, forMe)
    const newGroupId = generateId()
    await db.insert(permissionGroup).values({
      id: newGroupId,
      organizationId,
      name: 'Moved',
      createdBy: adminId,
      isDefault: false,
      config: { allowedIntegrations: ['agent'] },
    })
    await db.execute(sql`
      INSERT INTO permission_group_workspace (id, permission_group_id, workspace_id, organization_id)
      VALUES (${generateId()}, ${newGroupId}, ${workspaceId}, ${organizationId})
    `)
    try {
      const entry = await choicesFor(memberId, SLACK)
      expect(entry.choices).toMatchObject([
        { requestedFor: 'workspace' },
        { requestedFor: 'requester_everywhere', pendingRequestId: null },
      ])
      const again = await ask(memberId, SLACK, { ...forMe, in: otherWorkspaceId })
      expect(again.id).not.toBe(request.id)
      expect(await review(again.id, 'grant')).toMatchObject({ canApply: true })

      /** Asking again replaced the old request, so its closing sends the member no email. */
      emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
      emailMailerMockFns.mockSendEmail.mockClear()
      emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
      await permissionAccessRequestOutboxHandlers[PERMISSION_ACCESS_REQUEST_DECIDED_EVENT](
        { requestId: request.id },
        {
          eventId: generateId(),
          eventType: PERMISSION_ACCESS_REQUEST_DECIDED_EVENT,
          attempts: 0,
          maxAttempts: 10,
          signal: new AbortController().signal,
          checkpointPayload: async () => {},
        }
      )
      expect(emailMailerMockFns.mockSendEmail).not.toHaveBeenCalled()
    } finally {
      await db.delete(permissionGroup).where(eq(permissionGroup.id, newGroupId))
    }
  })

  it('replaces an “every workspace” request once the workspace it was filed from is archived', async () => {
    const forMe = { requestedFor: 'requester_everywhere' } as const
    const request = await ask(memberId, SLACK, forMe)
    const origin = eq(workspace.id, workspaceId)
    await db.update(workspace).set({ archivedAt: new Date() }).where(origin)
    try {
      const again = await ask(memberId, SLACK, { ...forMe, in: otherWorkspaceId })
      expect(again.id).not.toBe(request.id)
      expect(await review(again.id, 'grant')).toMatchObject({ canApply: true })
    } finally {
      await db.update(workspace).set({ archivedAt: null }).where(origin)
    }
  })

  it('refuses an approval reviewed before someone else gained the workspace', async () => {
    const request = await ask(memberId, SCHEDULE)
    const theirs = and(eq(permissions.userId, outsiderId), eq(permissions.entityId, workspaceId))
    const [permission] = await db.delete(permissions).where(theirs).returning()
    const { fingerprint } = await review(request.id, 'workspace_grant')
    await db.insert(permissions).values(permission)
    await expect(
      resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId,
          requestId: request.id,
          decision: {
            action: 'apply',
            expectedFingerprint: fingerprint,
            outcome: 'workspace_grant',
          },
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('refuses an approval reviewed before someone else joined', async () => {
    const first = await ask(memberId, SCHEDULE)
    const { fingerprint } = await review(first.id, 'workspace_grant')
    await ask(peerId, SCHEDULE)
    await expect(
      resolveAccessRequest.execute({
        principal: admin,
        input: {
          organizationId,
          requestId: first.id,
          decision: {
            action: 'apply',
            expectedFingerprint: fingerprint,
            outcome: 'workspace_grant',
          },
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await workspaceGrants()).toEqual([])
  })

  it('offers and accepts no personal grant for an item only automated runs use', async () => {
    for (const requestedFor of ['requester', 'requester_everywhere'] as const)
      await expect(ask(memberId, SCHEDULE, { requestedFor })).rejects.toMatchObject({
        code: 'validation',
      })
    const request = await ask(memberId, SCHEDULE)
    expect(await review(request.id, 'grant')).toMatchObject({
      canApply: false,
      outcomes: ['workspace_grant', 'policy'],
    })
    await expect(approve(request.id, 'grant')).rejects.toMatchObject({ code: 'conflict' })
  })

  it('tells the requester when a person got what the workspace needed, and lets them ask again', async () => {
    const request = await ask(memberId, SLACK, { requestedFor: 'workspace' })
    expect(await review(request.id, 'grant')).toMatchObject({ appliesIn: 'workspace' })
    await approve(request.id, 'grant', { appliesIn: 'everywhere', note: 'Only you for now' })
    expect(await mine(memberId)).toMatchObject([
      {
        requestedFor: 'workspace',
        grantedFor: 'requester_everywhere',
        decisionReason: 'Only you for now',
      },
    ])
    await expect(useBlock(memberId, 'slack_v2')).resolves.toBeUndefined()
    await expect(run('slack_v2')).rejects.toThrow(REFUSED)

    const entry = await choicesFor(memberId, SLACK)
    expect(entry.choices).toMatchObject([
      {
        requestedFor: 'workspace',
        state: 'requestable',
        reason: 'You can use this, but automated runs here can’t.',
      },
      { requestedFor: 'requester_everywhere', state: 'allowed' },
    ])
    const again = await ask(memberId, SLACK, { requestedFor: 'workspace' })
    await approve(again.id, 'workspace_grant')
    await expect(run('slack_v2')).resolves.toBeUndefined()
  })

  it('gives “just me” in every workspace that allows it, from one request', async () => {
    const forMe = { requestedFor: 'requester_everywhere' } as const
    const request = await ask(memberId, SLACK, forMe)
    expect((await ask(memberId, SLACK, { ...forMe, in: otherWorkspaceId })).id).toBe(request.id)
    const shared = await ask(memberId, SLACK, { requestedFor: 'workspace' })
    expect(shared.id).not.toBe(request.id)
    expect((await inbox()).total).toBe(2)

    await approve(request.id, 'grant')
    await expect(useBlock(memberId, 'slack_v2')).resolves.toBeUndefined()
    await expect(useBlock(memberId, 'slack_v2', otherWorkspaceId)).resolves.toBeUndefined()
    await expect(useBlock(memberId, 'slack_v2', lockedWorkspaceId)).rejects.toThrow(REFUSED)
    await expect(useBlock(peerId, 'slack_v2')).rejects.toThrow(REFUSED)
    await expect(run('slack_v2')).rejects.toThrow(REFUSED)
    expect((await inbox()).requests).toMatchObject([{ id: shared.id }])
  })

  it('gives “just me” the item itself when the person already has only what it needs', async () => {
    const tool = { kind: 'tool', id: 'slack_canvas' } as const
    const useTool = () =>
      assertPermissionsAllowed({
        userId: memberId,
        workspaceId: otherWorkspaceId,
        blockType: 'slack_v2',
        toolId: tool.id,
        grants: true,
      })
    const strictGroupId = generateId()
    await db.insert(permissionGroup).values({
      id: strictGroupId,
      organizationId,
      name: 'Strict',
      createdBy: adminId,
      isDefault: false,
      config: { allowedIntegrations: ['agent'], deniedTools: [tool.id] },
    })
    await db.execute(sql`
      INSERT INTO permission_group_workspace (id, permission_group_id, workspace_id, organization_id)
      VALUES (${generateId()}, ${strictGroupId}, ${otherWorkspaceId}, ${organizationId})
    `)
    try {
      const request = await ask(memberId, tool, { requestedFor: 'requester_everywhere' })
      await createAccessGrant.execute({
        principal: admin,
        input: {
          organizationId,
          name: 'Slack only',
          reason: 'Fixture',
          audience: 'people',
          appliesEverywhere: true,
          members: [{ userId: memberId, endsAt: null }],
          items: ['integration:slack_v2'],
        },
      })
      await expect(useTool()).rejects.toThrow(REFUSED)
      await approve(request.id, 'grant')
      await expect(useTool()).resolves.toBeUndefined()
    } finally {
      await db.delete(permissionGroup).where(eq(permissionGroup.id, strictGroupId))
    }
  })

  it('says the workspace already has an item, though the person who asked can only view it', async () => {
    const shared = await ask(memberId, SLACK, { requestedFor: 'workspace' })
    await approve(shared.id, 'workspace_grant')
    const request = await ask(viewerId, SLACK, { requestedFor: 'requester_everywhere' })
    expect(await review(request.id, 'workspace_grant')).toMatchObject({ alreadyAvailable: true })
  })

  it('lets only editors ask for the workspace, and only members ask for everywhere', async () => {
    expect((await choicesFor(viewerId, SCHEDULE)).choices).toMatchObject([
      {
        state: 'unavailable',
        reason: 'Ask someone who can edit this workspace to request this.',
      },
    ])
    await expect(ask(viewerId, SCHEDULE)).rejects.toMatchObject({ code: 'conflict' })
    const states = async (userId: string) =>
      (await choicesFor(userId, SLACK)).choices.map(({ requestedFor, state }) => [
        requestedFor,
        state,
      ])
    expect(await states(viewerId)).toEqual([
      ['workspace', 'unavailable'],
      ['requester_everywhere', 'requestable'],
    ])
    expect(await states(outsiderId)).toEqual([
      ['workspace', 'requestable'],
      ['requester_everywhere', 'unavailable'],
    ])
  })

  it('moves requests stored before they could name a workspace into its entry', async () => {
    const old = await ask(memberId, SCHEDULE)
    const peerOld = await ask(peerId, SCHEDULE)
    await db
      .update(permissionAccessRequest)
      .set({ requestedFor: 'requester', scopeKey: `workspace:${workspaceId}` })
      .where(inArray(permissionAccessRequest.id, [old.id, peerOld.id]))
    /** Until they move, the peer's next ask files a second request, in the shared entry. */
    const peerShared = await ask(peerId, SCHEDULE)
    expect(peerShared.id).not.toBe(peerOld.id)
    const statements = (await readFile(WORKSPACE_ONLY_REQUESTS_MIGRATION, 'utf8')).split(
      '--> statement-breakpoint'
    )
    for (let run = 0; run < 2; run++)
      for (const statement of statements) await db.execute(sql.raw(statement))
    const rows = await db
      .select({
        id: permissionAccessRequest.id,
        status: permissionAccessRequest.status,
        requestedFor: permissionAccessRequest.requestedFor,
      })
      .from(permissionAccessRequest)
      .where(inArray(permissionAccessRequest.id, [old.id, peerOld.id, peerShared.id]))
    expect(new Map(rows.map(({ id, ...row }) => [id, row]))).toEqual(
      new Map([
        [old.id, { status: 'pending', requestedFor: 'workspace' }],
        [peerOld.id, { status: 'closed', requestedFor: 'requester' }],
        [peerShared.id, { status: 'pending', requestedFor: 'workspace' }],
      ])
    )
    const list = await inbox()
    expect(list.total).toBe(1)
    expect(list.requests[0].requesters.map(({ id }) => id)).toEqual([memberId, peerId])
  })

  it('closes a joined request whose person lost the workspace, and approves the rest', async () => {
    const gone = await ask(outsiderId, SCHEDULE, { reason: 'No longer needed' })
    const kept = await ask(peerId, SCHEDULE, { reason: 'Nightly close' })
    const alsoKept = await ask(memberId, SCHEDULE)
    const lost = and(eq(permissions.userId, outsiderId), eq(permissions.entityId, workspaceId))
    const [permission] = await db.delete(permissions).where(lost).returning()
    try {
      const { reviewed, decided } = await approve(gone.id, 'workspace_grant')
      expect(reviewed).toMatchObject({
        id: kept.id,
        status: 'fulfilled',
        requesters: [{ requestId: kept.id }, { requestId: alsoKept.id }],
      })
      expect(decided.map(({ request }) => [request.id, request.status]).sort()).toEqual(
        [
          [gone.id, 'closed'],
          [kept.id, 'fulfilled'],
          [alsoKept.id, 'fulfilled'],
        ].sort()
      )
      expect(await workspaceGrants()).toMatchObject([{ reason: 'Nightly close' }])
    } finally {
      await db.insert(permissions).values(permission)
    }
  })

  it('keeps a grant whose requester left, and says who asked for it', async () => {
    await approve((await ask(outsiderId, SCHEDULE)).id, 'workspace_grant')
    await approve((await ask(memberId, SLACK, { requestedFor: 'workspace' })).id, 'workspace_grant')
    const [{ id: grantId }] = await workspaceGrants()
    const requestedBy = async () =>
      (
        await getAccessGrant.execute({ principal: admin, input: { organizationId, grantId } })
      ).requestedBy.map(({ name, left }) => [name, left])
    expect(await requestedBy()).toEqual([
      ['Antti', false],
      ['Otto', false],
    ])
    const access = eq(permissions.userId, outsiderId)
    const rows = await db.delete(permissions).where(access).returning()
    try {
      expect(await requestedBy()).toEqual([
        ['Antti', false],
        ['Otto', true],
      ])
      await expect(run('schedule')).resolves.toBeUndefined()
    } finally {
      await db.insert(permissions).values(rows)
    }
  })

  it('lets an owner no group restricts ask for the workspace, whose runs in their name still need it', async () => {
    await expect(useBlock(adminId, 'slack_v2')).resolves.toBeUndefined()
    await expect(run('slack_v2')).rejects.toThrow(REFUSED)
    const entry = await choicesFor(adminId, SLACK)
    expect(entry.state).toBe('allowed')
    expect(entry.choices).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ requestedFor: 'requester_everywhere', state: 'allowed' }),
        expect.objectContaining({ requestedFor: 'workspace', state: 'requestable' }),
      ])
    )

    const request = await ask(adminId, SLACK, { requestedFor: 'workspace' })
    await approve(request.id, 'workspace_grant')
    await expect(run('slack_v2')).resolves.toBeUndefined()
  })

  it('leaves an item people use for the person who asked', async () => {
    const request = await ask(memberId, TABLES)
    expect(request.requestedFor).toBe('requester')
    await expect(ask(peerId, TABLES, { requestedFor: 'workspace' })).rejects.toMatchObject({
      code: 'validation',
    })
    expect(await review(request.id, 'grant')).toMatchObject({
      outcomes: ['grant', 'workspace_grant', 'policy'],
      impact: { memberCount: 1 },
    })
    /** The owner, the three members and the outsider with access. */
    expect(await review(request.id, 'workspace_grant')).toMatchObject({
      impact: { memberCount: 5, workspaceNames: ['Finance'] },
    })
    await approve(request.id, 'policy')
    expect(await mine(memberId)).toMatchObject([{ grantedFor: 'group' }])
    /** One approved before requests said whom they were for does not read as changed. */
    await db
      .update(permissionAccessRequest)
      .set({ decision: sql`${permissionAccessRequest.decision} - 'appliesIn'` })
      .where(eq(permissionAccessRequest.id, request.id))
    expect(await mine(memberId)).toMatchObject([{ status: 'fulfilled', grantedFor: null }])
  })
})
