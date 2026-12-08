import { db } from '@sim/db'
import { deletedAccountIdentity, user, userStats } from '@sim/db/schema'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray, notInArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { recordDeletedAccountIdentities } from '@/lib/users/deleted-identity'
import { GET, PATCH } from '@/app/api/v1/admin/users/[id]/billing/route'

const ROOT_KEY = vi.hoisted(() => 'local-integration-root-key-not-a-real-secret')
vi.mock('@/lib/core/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/env')>()
  return { ...actual, env: { ...actual.env, ADMIN_API_KEY: ROOT_KEY } }
})

// The free allowance is withheld from returning identities only where billing runs.
vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isBillingEnabled: true }))

const userIds: string[] = []
const recordedHashes: string[] = []
afterAll(async () => {
  if (recordedHashes.length)
    await db
      .delete(deletedAccountIdentity)
      .where(inArray(deletedAccountIdentity.identityHash, recordedHashes))
  if (!userIds.length) return
  await db.delete(userStats).where(inArray(userStats.userId, userIds))
  await db.delete(user).where(inArray(user.id, userIds))
})

describe('GET /api/v1/admin/users/[id]/billing', () => {
  it('reads billing for a user without a stats row and creates none', async () => {
    const userId = generateId()
    userIds.push(userId)
    await db.insert(user).values({
      id: userId,
      name: 'No stats yet',
      email: `${userId}@billing-read.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })

    const response = await GET(
      new NextRequest(`http://localhost/api/v1/admin/users/${userId}/billing`, {
        headers: { 'x-admin-key': ROOT_KEY },
      }),
      { params: Promise.resolve({ id: userId }) }
    )

    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.data).toMatchObject({ userId, currentPeriodCost: '0', currentUsageLimit: null })
    const rows = await db.select().from(userStats).where(eq(userStats.userId, userId))
    expect(rows).toHaveLength(0)
  })
})

describe('PATCH /api/v1/admin/users/[id]/billing', () => {
  async function insertUser(email: string) {
    const id = generateId()
    userIds.push(id)
    await db.insert(user).values({
      id,
      name: 'Returning identity',
      email,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    return id
  }

  it('refuses an update with no updatable fields without creating a stats row', async () => {
    const userId = await insertUser(`${generateId()}@billing-patch.test`)

    const response = await PATCH(
      new NextRequest(`http://localhost/api/v1/admin/users/${userId}/billing`, {
        method: 'PATCH',
        headers: { 'x-admin-key': ROOT_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ currentPeriodCost: 10, reason: 'Ignored field only' }),
      }),
      { params: Promise.resolve({ id: userId }) }
    )

    expect(response.status).toBe(400)
    const rows = await db.select().from(userStats).where(eq(userStats.userId, userId))
    expect(rows).toHaveLength(0)
  })

  it('creates a missing stats row without the free allowance for a returning deleted identity', async () => {
    const email = `${generateId()}@billing-patch.test`
    const deletedId = await insertUser(email)
    const before = (
      await db.select({ hash: deletedAccountIdentity.identityHash }).from(deletedAccountIdentity)
    ).map((row) => row.hash)
    await recordDeletedAccountIdentities(db, deletedId)
    const recorded = await db
      .select({ hash: deletedAccountIdentity.identityHash })
      .from(deletedAccountIdentity)
      .where(before.length ? notInArray(deletedAccountIdentity.identityHash, before) : undefined)
    recordedHashes.push(...recorded.map((row) => row.hash))
    expect(recorded.length).toBeGreaterThan(0)
    await db.delete(user).where(eq(user.id, deletedId))
    const userId = await insertUser(email)

    const response = await PATCH(
      new NextRequest(`http://localhost/api/v1/admin/users/${userId}/billing`, {
        method: 'PATCH',
        headers: { 'x-admin-key': ROOT_KEY, 'content-type': 'application/json' },
        body: JSON.stringify({ currentUsageLimit: 50, reason: 'Support request' }),
      }),
      { params: Promise.resolve({ id: userId }) }
    )

    expect(response.status).toBe(200)
    const [stats] = await db.select().from(userStats).where(eq(userStats.userId, userId))
    expect(stats).toMatchObject({ freeTierEligible: false, currentUsageLimit: '50.00' })
  })
})
