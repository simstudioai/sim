/**
 * The admin bulk delete of an organization's permission groups, against real PostgreSQL
 * (SIM-1786). It runs under the locks every group write takes, so a group written while it runs is
 * deleted with the rest instead of surviving the churn it cleans up after.
 */
import { db } from '@sim/db'
import { organization, permissionGroup, user } from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { deleteAdminPermissionGroups } from '@/lib/admin/access-control/application'
import { acquireOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'

const organizationId = generateId()
const ownerId = generateId()

function groupRow(name: string) {
  return { id: generateId(), organizationId, name, createdBy: ownerId, config: {} }
}

/** The backend waiting on `pid`, once there is one. */
async function waitForBlockedBy(pid: number): Promise<void> {
  await expect
    .poll(
      async () =>
        (
          await db.execute<{ pid: number }>(
            sql`SELECT pid FROM pg_stat_activity WHERE ${pid} = ANY(pg_blocking_pids(pid))`
          )
        ).length,
      { timeout: 10_000 }
    )
    .toBeGreaterThan(0)
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values({
    id: ownerId,
    name: 'Bulk delete fixture',
    email: `${ownerId}@bulk-delete.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(organization).values({
    id: organizationId,
    slug: organizationId,
    name: 'Bulk delete fixture',
    createdAt: now,
  })
  await db.insert(permissionGroup).values(groupRow('Existing'))
})

afterAll(async () => {
  try {
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(eq(user.id, ownerId))
  } finally {
    await db.$client.end()
  }
})

describe('deleting an organization’s permission groups from the admin API', () => {
  it('waits for a group write in progress and deletes what it wrote', async () => {
    const holding = createDeferred<number>()
    const release = createDeferred<void>()
    const writer = db.transaction(async (tx) => {
      await acquireOrganizationMutationLock(tx, organizationId)
      await acquirePermissionGroupOrgLock(tx, organizationId, { lockTimeoutAlreadyBounded: true })
      await tx.insert(permissionGroup).values(groupRow('Written meanwhile'))
      const [connection] = await tx.execute<{ pid: number }>(sql`SELECT pg_backend_pid() AS pid`)
      holding.resolve(connection.pid)
      await release.promise
    })

    const writerPid = await holding.promise
    const deletion = deleteAdminPermissionGroups.execute({
      principal: { kind: 'admin', credential: { kind: 'environment' }, access: 'write' },
      input: { organizationId, reason: 'Plan churned' },
    })
    try {
      await waitForBlockedBy(writerPid)
    } finally {
      release.resolve()
    }

    await writer
    expect(await deletion).toMatchObject({ data: { success: true, deletedCount: 2 } })
    expect(
      await db
        .select({ id: permissionGroup.id })
        .from(permissionGroup)
        .where(eq(permissionGroup.organizationId, organizationId))
    ).toEqual([])
  })
})
