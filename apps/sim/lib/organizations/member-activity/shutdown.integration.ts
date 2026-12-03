/**
 * Member activity during shutdown against real PostgreSQL: once the process is told to stop,
 * a use recorded by a request still draining is written at once, not left for a timer that will
 * not fire. The flush interval is faked so only the draining rule can write it.
 */
import { db } from '@sim/db'
import { member, organization, organizationMemberActivityDaily, user } from '@sim/db/schema'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import {
  flushMemberActivity,
  recordMemberActivity,
  startMemberActivityRecorder,
} from '@/lib/organizations/member-activity/record'

const organizationId = generateId()
const userId = generateId()

function useSlack() {
  recordMemberActivity({
    userId,
    surface: 'slack',
    scope: { kind: 'organization', organizationId },
  })
}

async function slackUses() {
  const [row] = await db
    .select({ eventCount: organizationMemberActivityDaily.eventCount })
    .from(organizationMemberActivityDaily)
    .where(eq(organizationMemberActivityDaily.organizationId, organizationId))
  return row?.eventCount ?? 0
}

beforeAll(async () => {
  startMemberActivityRecorder()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const now = new Date()
  await db.insert(user).values({
    id: userId,
    name: 'Shutdown fixture',
    email: `${userId}@shutdown.test`,
    emailVerified: true,
    createdAt: now,
    updatedAt: now,
  })
  await db
    .insert(organization)
    .values({ id: organizationId, name: 'Shutdown fixture', slug: `shutdown-${organizationId}` })
  await db.insert(member).values({ id: generateId(), userId, organizationId, role: 'member' })
})

afterAll(async () => {
  vi.useRealTimers()
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, userId))
})

it('writes a use recorded after a shutdown signal without waiting for the timer', async () => {
  useSlack()
  await flushMemberActivity()
  expect(await slackUses()).toBe(1)

  process.emit('beforeExit', 0)
  // Let the shutdown flush finish, so only the draining rule can write the next use.
  await flushMemberActivity()
  useSlack()
  for (let attempt = 0; attempt < 40 && (await slackUses()) < 2; attempt++) await sleep(50)
  expect(await slackUses()).toBe(2)
})
