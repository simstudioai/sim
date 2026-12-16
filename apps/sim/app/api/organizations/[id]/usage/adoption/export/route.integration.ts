/**
 * The adoption CSV export's authorization against real PostgreSQL and Redis: every member's
 * activity is for organization admins and owners only, so a member is refused before any read
 * while an admin gets one row per member.
 */
import { db } from '@sim/db'
import { member, organization, user } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => vi.stubEnv('USAGE_MONITORING_ENABLED', 'true'))
const sessionUser = vi.hoisted(() => ({ id: '' }))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: sessionUser.id }, session: { id: 'session-fixture' } }),
}))

import { GET } from '@/app/api/organizations/[id]/usage/adoption/export/route'

const organizationId = generateId()
const memberUserId = generateId()
const adminUserId = generateId()
const users = [memberUserId, adminUserId]

function exportAs(userId: string) {
  sessionUser.id = userId
  return GET(
    new NextRequest(
      `http://localhost:3000/api/organizations/${organizationId}/usage/adoption/export?preset=30d`
    ),
    { params: Promise.resolve({ id: organizationId }) }
  )
}

describe('adoption export', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      users.map((id) => ({
        id,
        name: 'Export fixture',
        email: `${id}@adoption-export.test`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(organization)
      .values({ id: organizationId, name: 'Export fixture', slug: `export-${organizationId}` })
    await db.insert(member).values([
      { id: generateId(), userId: memberUserId, organizationId, role: 'member' },
      { id: generateId(), userId: adminUserId, organizationId, role: 'admin' },
    ])
  })

  afterAll(async () => {
    await db.delete(organization).where(eq(organization.id, organizationId))
    await db.delete(user).where(inArray(user.id, users))
  })

  it('refuses a member who is not an admin or owner', async () => {
    const response = await exportAs(memberUserId)
    expect(response.status).toBe(403)
    expect(response.headers.get('Content-Type')).not.toContain('text/csv')
  })

  it('exports every member for an admin', async () => {
    const response = await exportAs(adminUserId)
    expect(response.status).toBe(200)
    expect(response.headers.get('Content-Type')).toContain('text/csv')
    expect((await response.text()).split('\n')).toHaveLength(3)
  })
})
