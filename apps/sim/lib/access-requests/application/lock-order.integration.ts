/**
 * Access-request writes against a role change or a removal for the same people, on real
 * PostgreSQL (SIM-1545). Every writer of workspace access locks organization `member` rows before
 * the workspace row; one that took the workspace first deadlocked against one that did not.
 *
 * Each test stops one write at a known lock, starts the other once it waits there, and releases
 * the first only after the second waits on it. Two writers that took the rows in opposite orders
 * can then only finish through a deadlock, which PostgreSQL counts even when a retry hides it.
 */
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  member,
  organization,
  organizationWebhookEvent,
  outboxEvent,
  permissionAccessRequest,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  subscription,
  user,
  workflow,
  workspace,
} from '@sim/db/schema'
import { readTestRedisUrl } from '@sim/db/testing/test-infrastructure'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { envFlagsMock, resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { redisConfigMock, redisConfigMockFns } from '@sim/testing/mocks/redis-config.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import Redis from 'ioredis'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { createAccessRequest } from '@/lib/access-requests/application/requests'
import {
  previewAccessRequest,
  resolveAccessRequest,
} from '@/lib/access-requests/application/review'
import type { CreateAccessRequestInput } from '@/lib/access-requests/types'
import { setOrganizationWorkspaceBudget } from '@/lib/billing/application/workspace-budgets/use-cases'
import type { DbTransaction } from '@/lib/db/types'
import {
  updateWorkspacePermissionRecords,
  WorkspaceBusyError,
} from '@/lib/workspaces/permissions/management-store'
import { removeWorkspaceMemberRecord } from '@/lib/workspaces/permissions/member-removal-store'
import { WORKSPACE_MODE } from '@/lib/workspaces/policy'

vi.mock('@/lib/core/config/env-flags', () => envFlagsMock)
vi.mock('@/lib/core/config/redis', () => redisConfigMock)
vi.mock('@sim/logger', async () => (await import('@sim/testing/mocks/logger.mock')).loggerMock)

const DAY_MS = 86_400_000

function newFixture() {
  return {
    orgId: generateId(),
    groupId: generateId(),
    /** Ranked, so the owner's member row sorts before the admin's in every ordered lock. */
    ownerId: `a-${generateId()}`,
    adminId: `b-${generateId()}`,
    otherAdminId: `c-${generateId()}`,
    writerId: `d-${generateId()}`,
    team: generateId(),
    other: generateId(),
  }
}

let f = newFixture()
let redis: Redis

function people() {
  return [f.ownerId, f.adminId, f.otherAdminId, f.writerId]
}

/**
 * An Enterprise organization's team workspace with a credit budget and a group hiding Tables:
 * its owner approves, two members administer the workspace, and a third writes in it. The first
 * admin and the writer also read another workspace, so leaving the team one keeps them in the
 * organization.
 */
async function seed() {
  const now = new Date()
  await db.insert(user).values(
    people().map((id) => ({
      id,
      name: `Fixture ${id}`,
      email: `${id}@lock-order.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db.insert(organization).values({
    id: f.orgId,
    name: 'Lock order fixture',
    slug: `lock-order-${f.orgId}`,
    orgUsageLimit: '1000',
    createdAt: now,
  })
  await db.insert(member).values([
    { id: generateId(), userId: f.ownerId, organizationId: f.orgId, role: 'owner' },
    { id: generateId(), userId: f.adminId, organizationId: f.orgId, role: 'member' },
    { id: generateId(), userId: f.otherAdminId, organizationId: f.orgId, role: 'member' },
    { id: generateId(), userId: f.writerId, organizationId: f.orgId, role: 'member' },
  ])
  await db.insert(subscription).values({
    id: generateId(),
    plan: 'enterprise',
    referenceId: f.orgId,
    status: 'active',
    metadata: { workspaces: 'unlimited' },
    periodStart: new Date(now.getTime() - DAY_MS),
    periodEnd: new Date(now.getTime() + 29 * DAY_MS),
  })
  const teamWorkspace = (id: string, name: string) => ({
    id,
    name,
    ownerId: f.ownerId,
    organizationId: f.orgId,
    workspaceMode: WORKSPACE_MODE.ORGANIZATION,
    billedAccountUserId: f.ownerId,
  })
  await insertWorkspaceFixture(db, [
    teamWorkspace(f.team, 'Lock order team'),
    teamWorkspace(f.other, 'Lock order other'),
  ])
  const grant = (
    userId: string,
    permissionType: 'admin' | 'write' | 'read',
    workspaceId = f.team
  ) => ({
    id: generateId(),
    userId,
    entityType: 'workspace' as const,
    entityId: workspaceId,
    permissionType,
  })
  await db
    .insert(permissions)
    .values([
      grant(f.adminId, 'admin'),
      grant(f.otherAdminId, 'admin'),
      grant(f.writerId, 'write'),
      grant(f.adminId, 'read', f.other),
      grant(f.writerId, 'read', f.other),
    ])
  await db.insert(permissionGroup).values({
    id: f.groupId,
    organizationId: f.orgId,
    name: 'No tables',
    config: { hideTablesTab: true },
    createdBy: f.ownerId,
  })
  await db.insert(permissionGroupWorkspace).values({
    id: generateId(),
    permissionGroupId: f.groupId,
    workspaceId: f.team,
    organizationId: f.orgId,
  })
  await setOrganizationWorkspaceBudget.execute({
    principal: session(f.ownerId),
    input: { organizationId: f.orgId, workspaceId: f.team, creditLimit: 200 },
  })
}

function session(userId: string): SessionPrincipal {
  return { kind: 'session', userId, sessionId: `session-${userId}` }
}

function fileRequest(userId: string, target: CreateAccessRequestInput['target']) {
  return createAccessRequest.execute({
    principal: session(userId),
    input: {
      scope: { kind: 'workspace', workspaceId: f.team },
      target,
      reason: 'Needed for the launch',
    },
  })
}

const BUDGET_TARGET = { kind: 'workspace_usage_limit', id: 'workspace' } as const
const TABLES_TARGET = { kind: 'feature', configKey: 'hideTablesTab' } as const

/** The owner applies the request as previewed, with `decision` added. */
async function approve(requestId: string, decision: { newWorkspaceLimitCredits?: number } = {}) {
  const { fingerprint } = await previewAccessRequest.execute({
    principal: session(f.ownerId),
    input: { organizationId: f.orgId, requestId },
  })
  return () =>
    resolveAccessRequest.execute({
      principal: session(f.ownerId),
      input: {
        organizationId: f.orgId,
        requestId,
        decision: { action: 'apply', expectedFingerprint: fingerprint, ...decision },
      },
    })
}

/**
 * Transactions retried after PostgreSQL broke a deadlock, read from the retry's own log line: the
 * database's deadlock counter can lag behind the test.
 */
function deadlockRetries() {
  return getMockLogger('DbTransaction').warn.mock.calls.filter(
    ([, meta]) => (meta as { code?: string } | undefined)?.code === '40P01'
  ).length
}

/** Deadlocks PostgreSQL has broken in this database, the ones a retry hid included. */
async function deadlocks() {
  const [row] = await db.execute<{ deadlocks: number }>(
    sql`select deadlocks::int as deadlocks from pg_stat_database where datname = current_database()`
  )
  return row.deadlocks
}

async function blockedBy(pid: number) {
  const rows = await db.execute<{ pid: number }>(sql`
    select pid from pg_stat_activity
    where datname = current_database() and ${pid} = any(pg_blocking_pids(pid))
  `)
  return rows.map((row) => row.pid)
}

/** The first backend waiting on `pid`, once there is one. */
async function waitForBlockedBy(pid: number): Promise<number> {
  return vi.waitFor(
    async () => {
      const [waiting] = await blockedBy(pid)
      if (waiting === undefined) throw new Error(`Nothing is waiting on backend ${pid}`)
      return waiting
    },
    { timeout: 5_000, interval: 25 }
  )
}

/** Holds what `lock` takes until released; writers wait on it in the order they start. */
async function hold(lock: (tx: DbTransaction) => Promise<unknown>) {
  const holding = createDeferred<number>()
  const released = createDeferred<void>()
  const holder = db.transaction(async (tx) => {
    const [backend] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
    await lock(tx)
    holding.resolve(backend.pid)
    await released.promise
  })
  return {
    pid: await holding.promise,
    release: async () => {
      released.resolve()
      await holder
    },
  }
}

/** A person's `user` row, which a write's account check waits on. */
const holdUserRow = (userId: string) =>
  hold((tx) => tx.select({ id: user.id }).from(user).where(eq(user.id, userId)).for('update'))

const holdWorkspaceRow = () =>
  hold((tx) =>
    tx.select({ id: workspace.id }).from(workspace).where(eq(workspace.id, f.team)).for('update')
  )

/**
 * Runs `write` while the other workspace admin changes `target`'s role: the write stops at
 * `heldUserId`'s account check, and goes on once the role change waits on it.
 */
async function raceRoleChange<T>(
  heldUserId: string,
  write: () => Promise<T>,
  change: { target: string; role: 'admin' | 'write' | 'read' }
) {
  const before = await deadlocks()
  const gate = await holdUserRow(heldUserId)
  const writing = write()
  let roleChange: ReturnType<typeof updateWorkspacePermissionRecords> | undefined
  try {
    const writerPid = await waitForBlockedBy(gate.pid)
    roleChange = updateWorkspacePermissionRecords(
      f.team,
      f.otherAdminId,
      [{ userId: change.target, permissions: change.role }],
      { actorHoldsGrants: true }
    )
    await waitForBlockedBy(writerPid)
  } finally {
    await gate.release()
  }
  const [written, changed] = await Promise.allSettled([writing, roleChange])
  return { written, changed, deadlocks: (await deadlocks()) - before }
}

async function roleOf(userId: string) {
  const [row] = await db
    .select({ permissionType: permissions.permissionType })
    .from(permissions)
    .where(and(eq(permissions.userId, userId), eq(permissions.entityId, f.team)))
  return row?.permissionType
}

beforeAll(async () => {
  redis = new Redis(readTestRedisUrl(), { lazyConnect: true, maxRetriesPerRequest: 0 })
  await redis.connect()
})

beforeEach(async () => {
  setEnvFlags({ isHosted: true, isBillingEnabled: true, isAccessControlEnabled: true })
  redisConfigMockFns.mockGetRedisClient.mockReturnValue(redis)
  getMockLogger('DbTransaction').warn.mockClear()
  f = newFixture()
  await seed()
})

afterEach(async () => {
  const requests = await db
    .select({ id: permissionAccessRequest.id })
    .from(permissionAccessRequest)
    .where(eq(permissionAccessRequest.organizationId, f.orgId))
  if (requests.length)
    await db.delete(outboxEvent).where(
      inArray(
        sql`${outboxEvent.payload} ->> 'requestId'`,
        requests.map(({ id }) => id)
      )
    )
  await db
    .delete(permissionAccessRequest)
    .where(eq(permissionAccessRequest.organizationId, f.orgId))
  await db
    .delete(organizationWebhookEvent)
    .where(eq(organizationWebhookEvent.organizationId, f.orgId))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [f.team, f.other]))
  await db.delete(permissionGroup).where(eq(permissionGroup.organizationId, f.orgId))
  await db.delete(subscription).where(eq(subscription.referenceId, f.orgId))
  await db.delete(member).where(eq(member.organizationId, f.orgId))
  await db.delete(organization).where(eq(organization.id, f.orgId))
  await db.delete(user).where(inArray(user.id, people()))
})

afterAll(async () => {
  resetEnvFlagsMock()
  await redis?.quit()
  await db.$client.end()
})

describe('access-request writes against role changes and removals, on PostgreSQL', () => {
  it('approves a budget request while the requester’s role changes, without deadlocking', async () => {
    const { request } = await fileRequest(f.adminId, BUDGET_TARGET)
    const apply = await approve(request.id, { newWorkspaceLimitCredits: 500 })

    const race = await raceRoleChange(f.ownerId, apply, { target: f.adminId, role: 'write' })

    expect(race.deadlocks).toBe(0)
    expect(deadlockRetries()).toBe(0)
    expect(race.written).toMatchObject({
      status: 'fulfilled',
      value: { request: { status: 'fulfilled' } },
    })
    expect(race.changed).toMatchObject({ status: 'fulfilled' })
    expect(await roleOf(f.adminId)).toBe('write')
  })

  it('approves a permission request while the requester’s role changes, without deadlocking', async () => {
    const { request } = await fileRequest(f.writerId, TABLES_TARGET)
    const apply = await approve(request.id)

    const race = await raceRoleChange(f.writerId, apply, { target: f.writerId, role: 'read' })

    expect(race.deadlocks).toBe(0)
    expect(deadlockRetries()).toBe(0)
    expect(race.written).toMatchObject({
      status: 'fulfilled',
      value: { request: { status: 'fulfilled' } },
    })
    expect(race.changed).toMatchObject({ status: 'fulfilled' })
    expect(await roleOf(f.writerId)).toBe('read')
  })

  /**
   * Approval now locks member rows before the workspace, so removal must too: with removal's
   * member-row lock reverted, removal holds the workspace while approval holds the requester.
   */
  it('approves a budget request while the requester is removed from the workspace, without deadlocking', async () => {
    const { request } = await fileRequest(f.adminId, BUDGET_TARGET)
    const apply = await approve(request.id, { newWorkspaceLimitCredits: 500 })
    const before = await deadlocks()
    const gate = await holdWorkspaceRow()

    const removing = removeWorkspaceMemberRecord(
      f.team,
      f.adminId,
      {
        kind: 'user',
        userId: f.ownerId,
      },
      { actorId: f.ownerId }
    )
    let approving: ReturnType<typeof apply> | undefined
    try {
      const removalPid = await waitForBlockedBy(gate.pid)
      approving = apply()
      await waitForBlockedBy(removalPid)
    } finally {
      await gate.release()
    }
    const [removed, approved] = await Promise.allSettled([removing, approving])

    expect(await deadlocks()).toBe(before)
    expect(deadlockRetries()).toBe(0)
    expect(removed).toMatchObject({ status: 'fulfilled' })
    expect(approved).toMatchObject({
      status: 'rejected',
      reason: {
        code: 'conflict',
        message: 'The requester’s membership changed. Ask them to send a new request.',
      },
    })
    expect(await roleOf(f.adminId)).toBeUndefined()
  })

  /**
   * Removing someone who created shared work hands it to the workspace's billed account, here the
   * owner, whose organization admin role stands in for a grant: the handoff reads the owner's
   * member row, which the owner's approval of the leaver's request holds.
   */
  it('approves a budget request while its requester leaves work to the approver, without deadlocking', async () => {
    const now = new Date()
    await db.insert(workflow).values({
      id: generateId(),
      userId: f.adminId,
      workspaceId: f.team,
      name: 'Shared work',
      lastSynced: now,
      createdAt: now,
      updatedAt: now,
    })
    const { request } = await fileRequest(f.adminId, BUDGET_TARGET)
    const apply = await approve(request.id, { newWorkspaceLimitCredits: 500 })
    const before = await deadlocks()
    const gate = await holdUserRow(f.ownerId)

    const removing = removeWorkspaceMemberRecord(
      f.team,
      f.adminId,
      {
        kind: 'user',
        userId: f.otherAdminId,
      },
      { actorId: f.otherAdminId }
    )
    let approving: ReturnType<typeof apply> | undefined
    try {
      const removalPid = await waitForBlockedBy(gate.pid)
      approving = apply()
      await waitForBlockedBy(removalPid)
    } finally {
      await gate.release()
    }
    const [removed, approved] = await Promise.allSettled([removing, approving])

    expect(await deadlocks()).toBe(before)
    expect(deadlockRetries()).toBe(0)
    expect(removed).toMatchObject({ status: 'fulfilled' })
    expect(approved).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } })
    expect(await roleOf(f.adminId)).toBeUndefined()
  })

  it('removes a member while their role changes, without deadlocking', async () => {
    const before = await deadlocks()
    const gate = await holdWorkspaceRow()

    const removing = removeWorkspaceMemberRecord(
      f.team,
      f.writerId,
      {
        kind: 'user',
        userId: f.otherAdminId,
      },
      { actorId: f.otherAdminId }
    )
    let roleChange: ReturnType<typeof updateWorkspacePermissionRecords> | undefined
    try {
      const removalPid = await waitForBlockedBy(gate.pid)
      roleChange = updateWorkspacePermissionRecords(
        f.team,
        f.otherAdminId,
        [{ userId: f.writerId, permissions: 'read' }],
        { actorHoldsGrants: true }
      )
      await waitForBlockedBy(removalPid)
    } finally {
      await gate.release()
    }
    const [removed, changed] = await Promise.allSettled([removing, roleChange])

    expect(await deadlocks()).toBe(before)
    expect(deadlockRetries()).toBe(0)
    expect(removed).toMatchObject({ status: 'fulfilled' })
    expect(changed).toMatchObject({ status: 'rejected' })
    expect(await roleOf(f.writerId)).toBeUndefined()
  })

  it('gives up removing a member after the bounded lock wait when the workspace stays locked', async () => {
    const gate = await holdWorkspaceRow()
    const started = Date.now()
    try {
      await expect(
        removeWorkspaceMemberRecord(
          f.team,
          f.writerId,
          { kind: 'user', userId: f.otherAdminId },
          { actorId: f.otherAdminId }
        )
      ).rejects.toBeInstanceOf(WorkspaceBusyError)
    } finally {
      await gate.release()
    }
    /** Three attempts at the 3 s bound, not at the invitation key's 10 s. */
    expect(Date.now() - started).toBeLessThan(20_000)
  }, 60_000)

  it('files a request while the filer’s role changes, without deadlocking', async () => {
    const race = await raceRoleChange(f.adminId, () => fileRequest(f.adminId, BUDGET_TARGET), {
      target: f.adminId,
      role: 'write',
    })

    expect(race.deadlocks).toBe(0)
    expect(deadlockRetries()).toBe(0)
    expect(race.written).toMatchObject({
      status: 'fulfilled',
      value: { request: { status: 'pending' } },
    })
    expect(race.changed).toMatchObject({ status: 'fulfilled' })
    expect(await roleOf(f.adminId)).toBe('write')
  })
})
