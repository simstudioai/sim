/**
 * Content use during shutdown against real PostgreSQL: stamps still pending when the process is
 * told to stop are written then, including stamps recorded through a second copy of the module
 * (as a separate bundle loads it), a use recorded while draining is written at once, and a failed
 * shutdown write is tried once more. The flush interval is faked so only the shutdown rule can
 * write them.
 */
import { db } from '@sim/db'
import {
  document,
  documentLastUsed,
  knowledgeBase,
  organization,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest'
import { recordContentUse, startContentUseRecorder } from '@/lib/content-use/record'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'

const ids = createKnowledgeAclFixtureIds()

async function seedDocument() {
  const id = generateId()
  await db.insert(document).values({
    id,
    knowledgeBaseId: ids.knowledgeBaseId,
    filename: `${id}.txt`,
    fileUrl: '',
    fileSize: 1,
    mimeType: 'text/plain',
  })
  return id
}

async function isStamped(id: string) {
  const [row] = await db
    .select({ id: documentLastUsed.documentId })
    .from(documentLastUsed)
    .where(eq(documentLastUsed.documentId, id))
  return row !== undefined
}

async function eventually(id: string) {
  for (let attempt = 0; attempt < 40 && !(await isStamped(id)); attempt++) await sleep(50)
  return isStamped(id)
}

beforeAll(async () => {
  await seedKnowledgeAclFixture(ids)
  startContentUseRecorder()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
})

afterEach(() => vi.restoreAllMocks())

afterAll(async () => {
  vi.useRealTimers()
  await db.delete(knowledgeBase).where(eq(knowledgeBase.id, ids.knowledgeBaseId))
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
  await db.delete(organization).where(eq(organization.id, ids.organizationId))
  await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
})

it('writes pending stamps from every copy of the module on shutdown, then uses while draining', async () => {
  const pending = await seedDocument()
  recordContentUse({ documentIds: [pending] })
  vi.resetModules()
  const otherCopy = await import('@/lib/content-use/record')
  const fromOtherCopy = await seedDocument()
  otherCopy.recordContentUse({ documentIds: [fromOtherCopy] })
  await sleep(100)
  expect(await isStamped(pending)).toBe(false)
  expect(await isStamped(fromOtherCopy)).toBe(false)

  process.emit('beforeExit', 0)
  expect(await eventually(pending)).toBe(true)
  expect(await eventually(fromOtherCopy)).toBe(true)

  const draining = await seedDocument()
  otherCopy.recordContentUse({ documentIds: [draining] })
  expect(await eventually(draining)).toBe(true)
})

it.each([
  { failures: 1, stamped: true },
  { failures: 3, stamped: false },
])('tries a failed shutdown write once more ($failures failing)', async ({ failures, stamped }) => {
  delete (globalThis as Record<symbol, unknown>)[Symbol.for('sim.content-use')]
  startContentUseRecorder()
  const pending = await seedDocument()
  recordContentUse({ documentIds: [pending] })
  const writes = vi.spyOn(db, 'transaction')
  for (let failure = 0; failure < failures; failure++)
    writes.mockRejectedValueOnce(new Error('database down'))

  process.emit('beforeExit', 0)
  if (stamped) expect(await eventually(pending)).toBe(true)
  else {
    const settled = () => writes.mock.settledResults[1]?.type === 'rejected'
    for (let attempt = 0; attempt < 40 && !settled(); attempt++) await sleep(50)
    expect(await isStamped(pending)).toBe(false)
  }
  expect(writes).toHaveBeenCalledTimes(2)
})
