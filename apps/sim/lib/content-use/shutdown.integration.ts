/**
 * Content use during shutdown against real PostgreSQL: stamps still pending when the process is
 * told to stop are written then, and a use recorded while draining is written at once. The flush
 * interval is faked so only the shutdown rule can write them.
 */
import { db } from '@sim/db'
import { document, knowledgeBase, organization, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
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
    .select({ lastUsedAt: document.lastUsedAt })
    .from(document)
    .where(eq(document.id, id))
  return row?.lastUsedAt != null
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

afterAll(async () => {
  vi.useRealTimers()
  await db.delete(knowledgeBase).where(eq(knowledgeBase.id, ids.knowledgeBaseId))
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
  await db.delete(organization).where(eq(organization.id, ids.organizationId))
  await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
})

it('writes pending stamps on shutdown, then any use recorded while draining', async () => {
  const pending = await seedDocument()
  recordContentUse({ documentIds: [pending] })
  await sleep(100)
  expect(await isStamped(pending)).toBe(false)

  process.emit('beforeExit', 0)
  expect(await eventually(pending)).toBe(true)

  const draining = await seedDocument()
  recordContentUse({ documentIds: [draining] })
  expect(await eventually(draining)).toBe(true)
})
