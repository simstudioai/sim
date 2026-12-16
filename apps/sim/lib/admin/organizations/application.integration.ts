/**
 * The Admin organization create and delete races against real PostgreSQL. A transaction the test
 * holds stands in for the competing request, so each interleaving happens on every run rather
 * than only under load: the waiting request is released only once Postgres reports it blocked.
 */
import { db } from '@sim/db'
import {
  member,
  organization,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
  permissions,
  subscription,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { createRouteContext } from '@sim/testing/helpers/http'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { createOrganizationWithOwner } from '@/lib/billing/organizations/create-organization'
import {
  acquireOrganizationMutationLock,
  acquireUserBillingIdentityLock,
} from '@/lib/billing/organizations/identity-lock'
import type { DbTransaction } from '@/lib/db/types'
import { DELETE as deleteOrganization } from '@/app/api/v1/admin/organizations/[id]/route'
import { POST as createOrganization } from '@/app/api/v1/admin/organizations/route'

const ADMIN_KEY = vi.hoisted(() => {
  process.env.ADMIN_API_KEY = 'admin-organization-race-fixture-key'
  return process.env.ADMIN_API_KEY
})

const userIds: string[] = []
const workspaceIds: string[] = []

afterAll(async () => {
  if (workspaceIds.length > 0) {
    await db.delete(permissions).where(inArray(permissions.entityId, workspaceIds))
    await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  }
  if (userIds.length === 0) return
  await db.delete(userStats).where(inArray(userStats.userId, userIds))
  const memberships = await db
    .select({ organizationId: member.organizationId })
    .from(member)
    .where(inArray(member.userId, userIds))
  const organizationIds = memberships.map((row) => row.organizationId)
  if (organizationIds.length > 0) {
    await db.delete(subscription).where(inArray(subscription.referenceId, organizationIds))
    await db.delete(organization).where(inArray(organization.id, organizationIds))
  }
  await db.delete(user).where(inArray(user.id, userIds))
})

async function createUser(): Promise<string> {
  const id = `admin-org-race-${generateId()}`
  const now = new Date()
  await db.insert(user).values({
    id,
    name: 'Admin Organization Race',
    email: `${id}@admin-org-race.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  userIds.push(id)
  return id
}

function adminRequest(method: string, path: string, body?: unknown): NextRequest {
  return new NextRequest(`http://localhost:3000${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-admin-key': ADMIN_KEY },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

/**
 * Opens a transaction that takes a lock through `lock` and keeps it until `release`, running
 * `beforeCommit` inside it first. Resolves once the lock is held, with the holder's backend pid.
 */
async function holdLock(
  lock: (tx: DbTransaction) => Promise<void>,
  beforeCommit?: (tx: DbTransaction) => Promise<void>
) {
  const held = createDeferred<number>()
  const release = createDeferred<void>()
  const transaction = db.transaction(async (tx) => {
    const [backend] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
    await lock(tx)
    held.resolve(backend.pid)
    await release.promise
    await beforeCommit?.(tx)
  })
  transaction.catch(held.reject)
  const pid = await held.promise
  return {
    pid,
    async release() {
      release.resolve()
      await transaction
    },
  }
}

/** Waits until `count` sessions in this database are blocked behind `blockerPid`. */
async function waitForBlockedSessions(blockerPid: number, count: number) {
  await expect
    .poll(
      async () =>
        (
          await db.execute(sql`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database() AND ${blockerPid} = ANY(pg_blocking_pids(pid))
          `)
        ).length,
      { timeout: 5_000, interval: 10 }
    )
    .toBe(count)
}

describe('Admin organization races in PostgreSQL', () => {
  it('answers a concurrent duplicate create with the same 400 as a sequential one', async () => {
    const ownerId = await createUser()
    const suffix = generateId().slice(0, 8)
    const holder = await holdLock((tx) => acquireUserBillingIdentityLock(tx, ownerId))

    const creates = ['a', 'b'].map((label) =>
      createOrganization(
        adminRequest('POST', '/api/v1/admin/organizations', {
          name: `Race ${label}`,
          ownerId,
          slug: `race-${label}-${suffix}`,
        }),
        {}
      )
    )
    try {
      await waitForBlockedSessions(holder.pid, 2)
    } finally {
      await holder.release()
    }
    const responses = await Promise.all(creates)

    const statuses = responses.map((response) => response.status).sort()
    expect(statuses).toEqual([200, 400])
    const refused = responses.find((response) => response.status === 400)
    expect(await refused?.json()).toMatchObject({
      error: { message: expect.stringContaining('already a member of another organization') },
    })
    expect(await db.select().from(member).where(eq(member.userId, ownerId))).toHaveLength(1)
  })

  it('refuses a delete when a subscription is attached while it waits for the organization lock', async () => {
    const ownerId = await createUser()
    const slug = `race-delete-${generateId().slice(0, 8)}`
    const { organizationId } = await createOrganizationWithOwner({
      ownerUserId: ownerId,
      name: 'Race delete',
      slug,
      actor: { type: 'user', userId: ownerId },
    })
    const subscriptionId = generateId()
    const holder = await holdLock(
      (tx) => acquireOrganizationMutationLock(tx, organizationId),
      async (tx) => {
        await tx.insert(subscription).values({
          id: subscriptionId,
          plan: 'team',
          referenceId: organizationId,
          status: 'active',
        })
      }
    )

    const deleted = deleteOrganization(
      adminRequest(
        'DELETE',
        `/api/v1/admin/organizations/${organizationId}?confirmSlug=${encodeURIComponent(slug)}`
      ),
      createRouteContext({ id: organizationId })
    )
    try {
      await waitForBlockedSessions(holder.pid, 1)
    } finally {
      await holder.release()
    }
    const response = await deleted

    expect(response.status).toBe(409)
    expect(
      await db.select().from(organization).where(eq(organization.id, organizationId))
    ).toHaveLength(1)
    expect(
      await db.select().from(subscription).where(eq(subscription.id, subscriptionId))
    ).toMatchObject([{ referenceId: organizationId }])
  })

  it('records no webhook event while deleting an organization whose workspaces have members', async () => {
    const ownerId = await createUser()
    const memberId = await createUser()
    await db.insert(userStats).values({ id: generateId(), userId: ownerId })
    const slug = `delete-hooks-${generateId().slice(0, 8)}`
    const { organizationId } = await createOrganizationWithOwner({
      ownerUserId: ownerId,
      name: 'Delete with webhooks',
      slug,
      actor: { type: 'system', name: 'Test' },
    })
    const workspaceId = generateId()
    workspaceIds.push(workspaceId)
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Organization workspace',
      ownerId,
      billedAccountUserId: ownerId,
      workspaceMode: 'organization',
      organizationId,
    })
    await db.insert(permissions).values(
      [ownerId, memberId].map((userId) => ({
        id: generateId(),
        userId,
        entityType: 'workspace' as const,
        entityId: workspaceId,
        permissionType: 'admin' as const,
      }))
    )
    await db.insert(organizationWebhookEndpoint).values({
      id: generateId(),
      organizationId,
      url: 'https://hooks.example.test/sim',
      eventTypes: ['workspace.member.added', 'workspace.member.removed', 'access_request.resolved'],
      encryptedSecret: 'not-read-by-these-tests',
    })

    const response = await deleteOrganization(
      adminRequest(
        'DELETE',
        `/api/v1/admin/organizations/${organizationId}?confirmSlug=${encodeURIComponent(slug)}`
      ),
      createRouteContext({ id: organizationId })
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: { workspacesDetached: 1 } })
    expect(
      await db
        .select({ id: organizationWebhookEvent.id })
        .from(organizationWebhookEvent)
        .where(eq(organizationWebhookEvent.organizationId, organizationId))
    ).toEqual([])
  })
})
