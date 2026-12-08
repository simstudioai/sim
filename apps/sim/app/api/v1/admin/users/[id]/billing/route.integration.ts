import { db } from '@sim/db'
import { user, userStats } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { GET } from '@/app/api/v1/admin/users/[id]/billing/route'

const ROOT_KEY = vi.hoisted(() => 'local-integration-root-key-not-a-real-secret')
vi.mock('@/lib/core/config/env', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/env')>()
  return { ...actual, env: { ...actual.env, ADMIN_API_KEY: ROOT_KEY } }
})

const userIds: string[] = []
afterAll(async () => {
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
