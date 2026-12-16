/** Who finds importing from Glean in their settings, over real PostgreSQL. */
import { db } from '@sim/db'
import { sourceImport, sourceImportRun, sourceImportSettings } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { describe, expect, it } from 'vitest'
import { hasGleanImport } from '@/lib/glean/import/availability'
import { addPerson, withGleanFixtures } from '@/lib/glean/import/fixtures.test-helpers'
import { addMember } from '@/lib/meetings/fixtures.test-helpers'

withGleanFixtures({ root: '' })

async function organizationWith({ enabled }: { enabled: boolean }) {
  const { organizationId, userId } = await addPerson()
  await db
    .update(sourceImportSettings)
    .set({ enabled })
    .where(eq(sourceImportSettings.organizationId, organizationId))
  const other = await addMember(organizationId, 'member')
  const admin = await addMember(organizationId, 'owner')
  await db.delete(sourceImport).where(eq(sourceImport.organizationId, organizationId))
  const begin = (begun: Partial<typeof sourceImport.$inferInsert>) =>
    db
      .insert(sourceImport)
      .values({ id: generateId(), organizationId, userId, source: 'glean', ...begun })
  const sees = (viewer: string, isAdmin = false) =>
    hasGleanImport({ organizationId, userId: viewer, isAdmin })
  return { userId, other, admin, begin, sees }
}

describe('who finds importing from Glean in their settings', () => {
  it('shows every member once it is on', async () => {
    const { other, sees } = await organizationWith({ enabled: true })
    expect(await sees(other)).toBe(true)
  })

  it('keeps a report findable once it is off, for its owner and not for other members', async () => {
    const { userId, other, admin, begin, sees } = await organizationWith({ enabled: false })
    await begin({ firstImportedAt: new Date() })
    expect(await sees(userId)).toBe(true)
    expect(await sees(other)).toBe(false)
    expect(await sees(admin, true)).toBe(true)
  })

  it('keeps a first run that turning it off stopped findable', async () => {
    const { userId, other, begin, sees } = await organizationWith({ enabled: false })
    const [{ id: importId }] = await begin({}).returning()
    await db
      .insert(sourceImportRun)
      .values({ id: generateId(), importId, trigger: 'preview', status: 'paused' })
    expect(await sees(userId)).toBe(true)
    expect(await sees(other)).toBe(false)
  })

  it('does not take the organization’s own import for a member’s', async () => {
    const { admin, begin, sees } = await organizationWith({ enabled: false })
    await begin({
      scope: 'organization',
      userId: null,
      keepImporting: false,
      firstImportedAt: new Date(),
    })
    expect(await sees(admin, true)).toBe(false)
  })

  it('does not count someone who was only reminded', async () => {
    const { userId, admin, begin, sees } = await organizationWith({ enabled: false })
    await begin({ lastRemindedAt: new Date() })
    expect(await sees(userId)).toBe(false)
    expect(await sees(admin, true)).toBe(false)
  })
})
