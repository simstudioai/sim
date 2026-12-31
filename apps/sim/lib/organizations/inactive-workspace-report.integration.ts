/**
 * The monthly inactive workspace report against real PostgreSQL: the setting's route, the cron's
 * claim that sends each organization one report a month, and the email job that sends it.
 */
import { db } from '@sim/db'
import { member, organization, outboxEvent, project, user, workspace } from '@sim/db/schema'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({ userId: '' }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: state.userId }, session: { id: 'session-fixture' } }),
}))
vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

import { enqueueOutboxEvent, processOutboxEventById } from '@/lib/core/outbox/service'
import {
  claimInactiveWorkspaceReports,
  INACTIVE_WORKSPACE_REPORT_LIMIT,
  inactiveWorkspaceReportOutboxHandlers,
} from '@/lib/organizations/inactive-workspace-report'
import { INACTIVE_WORKSPACE_REPORT_EVENT } from '@/lib/organizations/inactive-workspace-report-event'
import {
  GET as readSetting,
  PUT as updateSetting,
} from '@/app/api/organizations/[id]/inactive-workspace-report/route'

const DAY_MS = 24 * 60 * 60 * 1000

/** Has the report on and more inactive workspaces than the email lists. */
const reportedOrganizationId = generateId()
/** Has the report off. */
const silentOrganizationId = generateId()
/** Has the report on, and every workspace is in use. */
const busyOrganizationId = generateId()
/** Has more owners and admins than one run of the job emails. */
const crowdedOrganizationId = generateId()
/** Turns the report on partway through a month. */
const lateOrganizationId = generateId()
const organizationIds = [
  lateOrganizationId,
  reportedOrganizationId,
  silentOrganizationId,
  busyOrganizationId,
  crowdedOrganizationId,
]

const ownerId = generateId()
const adminId = generateId()
const bannedAdminId = generateId()
const memberId = generateId()
const silentOwnerId = generateId()
const busyOwnerId = generateId()
const crowdedAdminIds = Array.from({ length: 52 }, () => generateId())
const userIds = [
  ownerId,
  adminId,
  bannedAdminId,
  memberId,
  silentOwnerId,
  busyOwnerId,
  ...crowdedAdminIds,
]
const emailOf = (userId: string) => `${userId}@inactive-report.test`

const workspaceIds: string[] = []
const INACTIVE_COUNT = INACTIVE_WORKSPACE_REPORT_LIMIT + 1
const inactiveName = (index: number) => `Unused ${String(index).padStart(2, '0')}`

async function seedWorkspace(
  organizationId: string,
  workspaceOwnerId: string,
  name: string,
  createdAt: Date,
  archivedAt?: Date
) {
  const id = generateId()
  workspaceIds.push(id)
  await db.insert(project).values({ id, name: 'Report', ownerId: workspaceOwnerId, organizationId })
  await db.insert(workspace).values({
    id,
    name,
    ownerId: workspaceOwnerId,
    projectId: id,
    organizationId,
    billedAccountUserId: workspaceOwnerId,
    workspaceMode: 'organization' as const,
    createdAt,
    archivedAt,
  })
}

/** The report jobs queued for `organizationId`. */
async function queuedReports(organizationId: string) {
  return db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, INACTIVE_WORKSPACE_REPORT_EVENT),
        sql`${outboxEvent.payload} ->> 'organizationId' = ${organizationId}`
      )
    )
}

/** Queues one report job, as the cron does or resumed from `afterMemberId`. */
function queueReport(
  organizationId: string,
  options: { afterMemberId?: string; maxAttempts?: number } = {}
) {
  return enqueueOutboxEvent(
    db,
    INACTIVE_WORKSPACE_REPORT_EVENT,
    { organizationId, afterMemberId: options.afterMemberId },
    { maxAttempts: options.maxAttempts }
  )
}

/** Runs the job once, now, as the outbox worker would once its backoff has passed. */
async function runOnce(id: string) {
  // The row takes the database's clock, which can run a moment ahead of this process's.
  await db
    .update(outboxEvent)
    .set({ availableAt: new Date(Date.now() - 1_000) })
    .where(eq(outboxEvent.id, id))
  return processOutboxEventById(id, inactiveWorkspaceReportOutboxHandlers)
}

/** Every send attempted so far, failed ones included. */
function attemptedSends() {
  return emailMailerMockFns.mockSendEmail.mock.calls.map(
    ([options]) => options as { to: string; html: string; emailType: string }
  )
}

/** Queues one report job and runs it until it completes, returning the emails it sent. */
async function runReport(organizationId: string) {
  const id = await queueReport(organizationId)
  let outcome = 'pending'
  for (let run = 0; run < 5 && outcome === 'pending'; run++) outcome = await runOnce(id)
  expect(outcome).toBe('completed')
  return attemptedSends()
}

/**
 * The reported organization's owners and admins in the order the job reaches them, the banned one
 * included, and the two it emails.
 */
async function reportedRecipients() {
  const reached = await db
    .select({ memberId: member.id, userId: member.userId, email: user.email })
    .from(member)
    .innerJoin(user, eq(user.id, member.userId))
    .where(
      and(
        eq(member.organizationId, reportedOrganizationId),
        inArray(member.userId, [ownerId, adminId, bannedAdminId])
      )
    )
    .orderBy(member.id)
  const [first, second] = reached.filter(({ userId }) => userId !== bannedAdminId)
  return { reached, first, second }
}

/** Fails the first `failures[address]` sends to each address; Infinity fails every one. */
function failSendsTo(failures: Record<string, number>) {
  const remaining = { ...failures }
  emailMailerMockFns.mockSendEmail.mockImplementation(async ({ to }: { to: string }) => {
    if ((remaining[to] ?? 0) > 0) {
      remaining[to]--
      return { success: false, message: 'provider unavailable' }
    }
    return { success: true, message: 'sent' }
  })
}

async function payloadOf(id: string) {
  const [row] = await db
    .select({ payload: outboxEvent.payload, status: outboxEvent.status })
    .from(outboxEvent)
    .where(eq(outboxEvent.id, id))
  return row as { payload: { afterMemberId?: string }; status: string }
}

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) => Promise<Response>

async function callSetting(handler: unknown, userId: string, body?: { enabled: boolean }) {
  state.userId = userId
  const response = await (handler as Handler)(
    new NextRequest(
      `http://localhost:3000/api/organizations/${reportedOrganizationId}/inactive-workspace-report`,
      body ? { method: 'PUT', body: JSON.stringify(body) } : undefined
    ),
    { params: Promise.resolve({ id: reportedOrganizationId }) }
  )
  return { status: response.status, body: await response.json() }
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    userIds.map((id, index) => ({
      id,
      name: `Report person ${index}`,
      email: emailOf(id),
      emailVerified: true,
      banned: id === bannedAdminId,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values([
    {
      id: reportedOrganizationId,
      name: 'Reported',
      slug: reportedOrganizationId,
      inactiveWorkspaceReportEnabled: true,
    },
    { id: silentOrganizationId, name: 'Silent', slug: silentOrganizationId },
    {
      id: busyOrganizationId,
      name: 'Busy',
      slug: busyOrganizationId,
      inactiveWorkspaceReportEnabled: true,
    },
    { id: lateOrganizationId, name: 'Late', slug: lateOrganizationId },
    {
      id: crowdedOrganizationId,
      name: 'Crowded',
      slug: crowdedOrganizationId,
      inactiveWorkspaceReportEnabled: true,
    },
  ])
  await db.insert(member).values(
    [
      { organizationId: reportedOrganizationId, userId: ownerId, role: 'owner' },
      { organizationId: reportedOrganizationId, userId: adminId, role: 'admin' },
      { organizationId: reportedOrganizationId, userId: bannedAdminId, role: 'admin' },
      { organizationId: reportedOrganizationId, userId: memberId, role: 'member' },
      { organizationId: silentOrganizationId, userId: silentOwnerId, role: 'owner' },
      { organizationId: busyOrganizationId, userId: busyOwnerId, role: 'owner' },
      ...crowdedAdminIds.map((userId, index) => ({
        organizationId: crowdedOrganizationId,
        userId,
        role: index === 0 ? 'owner' : 'admin',
      })),
    ].map((row) => ({ id: generateId(), ...row }))
  )
  const longAgo = new Date(Date.now() - 200 * DAY_MS)
  for (let index = 0; index < INACTIVE_COUNT; index++) {
    await seedWorkspace(reportedOrganizationId, ownerId, inactiveName(index), longAgo)
  }
  /** Archived, so neither listed nor counted. */
  await seedWorkspace(reportedOrganizationId, ownerId, 'Archived unused', longAgo, new Date())
  await seedWorkspace(silentOrganizationId, silentOwnerId, 'Silent unused', longAgo)
  await seedWorkspace(crowdedOrganizationId, crowdedAdminIds[0], 'Crowded unused', longAgo)
  await seedWorkspace(busyOrganizationId, busyOwnerId, 'Busy and new', new Date())
}, 60_000)

afterAll(async () => {
  await db.delete(outboxEvent).where(
    and(
      eq(outboxEvent.eventType, INACTIVE_WORKSPACE_REPORT_EVENT),
      sql`${outboxEvent.payload} ->> 'organizationId' IN (${sql.join(
        organizationIds.map((id) => sql`${id}`),
        sql`, `
      )})`
    )
  )
  await db.delete(workspace).where(inArray(workspace.id, workspaceIds))
  await db.delete(project).where(inArray(project.id, workspaceIds))
  await db.delete(member).where(inArray(member.organizationId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db.delete(user).where(inArray(user.id, userIds))
}, 60_000)

beforeEach(() => {
  emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
  emailMailerMockFns.mockSendEmail.mockReset()
  emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
})

describe('the inactive workspace report setting', () => {
  it('is read and changed only by organization owners and admins', async () => {
    expect((await callSetting(readSetting, memberId)).status).toBe(403)
    expect((await callSetting(updateSetting, memberId, { enabled: false })).status).toBe(403)
    const [row] = await db
      .select({ enabled: organization.inactiveWorkspaceReportEnabled })
      .from(organization)
      .where(eq(organization.id, reportedOrganizationId))
    expect(row.enabled).toBe(true)

    expect(await callSetting(updateSetting, adminId, { enabled: false })).toEqual({
      status: 200,
      body: { enabled: false },
    })
    expect(await callSetting(readSetting, ownerId)).toEqual({
      status: 200,
      body: { enabled: false },
    })
    expect((await callSetting(updateSetting, ownerId, { enabled: true })).status).toBe(200)
  })
})

describe('the monthly claim', () => {
  it('queues one report a month for each organization with it on, and none with it off', async () => {
    const now = new Date()
    await claimInactiveWorkspaceReports(now)
    expect(await queuedReports(reportedOrganizationId)).toHaveLength(1)
    expect(await queuedReports(busyOrganizationId)).toHaveLength(1)
    expect(await queuedReports(silentOrganizationId)).toHaveLength(0)

    await claimInactiveWorkspaceReports(now)
    expect(await queuedReports(reportedOrganizationId)).toHaveLength(1)

    const nextMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2))
    await claimInactiveWorkspaceReports(nextMonth)
    expect(await queuedReports(reportedOrganizationId)).toHaveLength(2)
    expect(await queuedReports(silentOrganizationId)).toHaveLength(0)
  })

  it('claims an organization that turns it on mid-month on the next daily run, once that month', async () => {
    const day = (month: number, date: number) => new Date(Date.UTC(2031, month, date, 15))
    await claimInactiveWorkspaceReports(day(2, 1))
    expect(await queuedReports(lateOrganizationId)).toHaveLength(0)

    await db
      .update(organization)
      .set({ inactiveWorkspaceReportEnabled: true })
      .where(eq(organization.id, lateOrganizationId))
    await claimInactiveWorkspaceReports(day(2, 15))
    expect(await queuedReports(lateOrganizationId)).toHaveLength(1)

    await claimInactiveWorkspaceReports(day(2, 16))
    await claimInactiveWorkspaceReports(day(2, 31))
    expect(await queuedReports(lateOrganizationId)).toHaveLength(1)

    await claimInactiveWorkspaceReports(day(3, 1))
    expect(await queuedReports(lateOrganizationId)).toHaveLength(2)
  })
})

describe('the report email', () => {
  it('goes to owners and admins only, never a banned one, as a notification', async () => {
    const sent = await runReport(reportedOrganizationId)
    expect(sent.map(({ to }) => to).sort()).toEqual([emailOf(ownerId), emailOf(adminId)].sort())
    expect(sent.every(({ emailType }) => emailType === 'notifications')).toBe(true)
  })

  it('lists the first workspaces by name and counts the rest', async () => {
    const [{ html }] = await runReport(reportedOrganizationId)
    expect(html).toContain(inactiveName(0))
    expect(html).toContain(inactiveName(INACTIVE_WORKSPACE_REPORT_LIMIT - 1))
    expect(html).not.toContain(inactiveName(INACTIVE_WORKSPACE_REPORT_LIMIT))
    expect(html).toContain('And 1 more.')
    expect(html).not.toContain('Archived unused')
    expect(html).toContain(`/o/${reportedOrganizationId}/settings/workspaces?group=inactive`)
  })

  it('sends nothing once the report is turned off after it was queued', async () => {
    await db
      .update(organization)
      .set({ inactiveWorkspaceReportEnabled: false })
      .where(eq(organization.id, reportedOrganizationId))
    try {
      expect(await runReport(reportedOrganizationId)).toEqual([])
    } finally {
      await db
        .update(organization)
        .set({ inactiveWorkspaceReportEnabled: true })
        .where(eq(organization.id, reportedOrganizationId))
    }
  })

  it('reaches every owner and admin exactly once across several runs of the job', async () => {
    const sent = await runReport(crowdedOrganizationId)
    expect(sent.map(({ to }) => to).sort()).toEqual(crowdedAdminIds.map(emailOf).sort())
  })

  it('retries a failed send from that recipient, never resending to anyone before it', async () => {
    const { reached, first, second } = await reportedRecipients()
    failSendsTo({ [second.email]: 1 })
    const id = await queueReport(reportedOrganizationId)

    expect(await runOnce(id)).toBe('pending')
    // Checkpointed at whoever it reached just before the failed recipient, never past it.
    const lastReached =
      reached[reached.findIndex(({ memberId }) => memberId === second.memberId) - 1]
    expect(await payloadOf(id)).toMatchObject({
      status: 'pending',
      payload: { afterMemberId: lastReached.memberId },
    })

    let outcome = 'pending'
    for (let run = 0; run < 5 && outcome === 'pending'; run++) outcome = await runOnce(id)
    expect(outcome).toBe('completed')
    expect(attemptedSends().map(({ to }) => to)).toEqual([first.email, second.email, second.email])
  })

  it('skips a recipient whose every attempt fails, and still reaches the rest', async () => {
    const { first, second } = await reportedRecipients()
    failSendsTo({ [first.email]: Number.POSITIVE_INFINITY })
    const id = await queueReport(reportedOrganizationId, { maxAttempts: 2 })

    let outcome = 'pending'
    for (let run = 0; run < 5 && outcome === 'pending'; run++) outcome = await runOnce(id)

    expect(outcome).toBe('completed')
    expect(attemptedSends().map(({ to }) => to)).toEqual([first.email, first.email, second.email])
  })

  it('gives each recipient the full retry budget, however many attempts the one before used', async () => {
    const { first, second } = await reportedRecipients()
    failSendsTo({ [first.email]: 1, [second.email]: 1 })
    const id = await queueReport(reportedOrganizationId, { maxAttempts: 2 })

    let outcome = 'pending'
    for (let run = 0; run < 8 && outcome === 'pending'; run++) outcome = await runOnce(id)

    expect(outcome).toBe('completed')
    expect(attemptedSends().map(({ to }) => to)).toEqual([
      first.email,
      first.email,
      second.email,
      second.email,
    ])
  })

  it('resumes after the recipient it reached last, sending nothing to anyone before', async () => {
    const { first, second } = await reportedRecipients()
    const id = await queueReport(reportedOrganizationId, { afterMemberId: first.memberId })
    expect(await runOnce(id)).toBe('completed')
    expect(attemptedSends().map(({ to }) => to)).toEqual([second.email])
  })

  it('sends nothing when no workspace is inactive', async () => {
    expect(await runReport(busyOrganizationId)).toEqual([])
  })
})
