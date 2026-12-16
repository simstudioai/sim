/**
 * Content-use stamps against real PostgreSQL: each target is stamped by id or storage key, at most
 * once a day, without waiting on a row another transaction holds, without failing the caller when
 * the write fails, and with the tracking start written once.
 */
import { db } from '@sim/db'
import {
  contentUseTracking,
  document,
  knowledgeBase,
  organization,
  user,
  workspace,
  workspaceFiles,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { flushContentUse, recordContentUse } from '@/lib/content-use/record'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'

const ids = createKnowledgeAclFixtureIds()
const seeded = seedKnowledgeAclFixture(ids)
const DAY_MS = 24 * 60 * 60 * 1000

async function seedDocument(lastUsedAt: Date | null = null) {
  await seeded
  const id = generateId()
  const storageKey = `kb/${id}.txt`
  await db.insert(document).values({
    id,
    knowledgeBaseId: ids.knowledgeBaseId,
    filename: `${id}.txt`,
    fileUrl: `/api/files/serve/${storageKey}`,
    storageKey,
    fileSize: 1,
    mimeType: 'text/plain',
    lastUsedAt,
  })
  return { id, storageKey }
}

async function seedFile() {
  await seeded
  const id = generateId()
  const key = `workspace/${ids.workspaceId}/${id}/notes.txt`
  await db.insert(workspaceFiles).values({
    id,
    userId: ids.aliceId,
    workspaceId: ids.workspaceId,
    context: 'workspace',
    key,
    originalName: `${id}.txt`,
    contentType: 'text/plain',
    sizeBytes: 1,
  })
  return { id, key }
}

async function documentLastUsedAt(id: string) {
  const [row] = await db
    .select({ lastUsedAt: document.lastUsedAt })
    .from(document)
    .where(eq(document.id, id))
  return row?.lastUsedAt ?? null
}

async function fileLastUsedAt(id: string) {
  const [row] = await db
    .select({ lastUsedAt: workspaceFiles.lastUsedAt })
    .from(workspaceFiles)
    .where(eq(workspaceFiles.id, id))
  return row?.lastUsedAt ?? null
}

afterAll(async () => {
  vi.restoreAllMocks()
  await db.delete(knowledgeBase).where(eq(knowledgeBase.id, ids.knowledgeBaseId))
  await deleteWorkspaceFixture(db, eq(workspace.id, ids.workspaceId))
  await db.delete(organization).where(eq(organization.id, ids.organizationId))
  await db.delete(user).where(inArray(user.id, [ids.aliceId, ids.bobId]))
})

describe('recordContentUse', () => {
  it('stamps documents and files by id and by storage key', async () => {
    const [byId, byKey] = [await seedDocument(), await seedDocument()]
    const [fileById, fileByKey] = [await seedFile(), await seedFile()]
    recordContentUse({
      documentIds: [byId.id],
      documentKeys: [byKey.storageKey],
      fileIds: [fileById.id],
      fileKeys: [fileByKey.key],
    })
    await flushContentUse()
    expect(await documentLastUsedAt(byId.id)).toBeInstanceOf(Date)
    expect(await documentLastUsedAt(byKey.id)).toBeInstanceOf(Date)
    expect(await fileLastUsedAt(fileById.id)).toBeInstanceOf(Date)
    expect(await fileLastUsedAt(fileByKey.id)).toBeInstanceOf(Date)
  })

  it('leaves a stamp under a day old alone, and renews an older one', async () => {
    const hourAgo = new Date(Date.now() - 60 * 60 * 1000)
    const twoDaysAgo = new Date(Date.now() - 2 * DAY_MS)
    const recent = await seedDocument(hourAgo)
    const stale = await seedDocument(twoDaysAgo)
    recordContentUse({ documentIds: [recent.id, stale.id] })
    await flushContentUse()
    expect(await documentLastUsedAt(recent.id)).toEqual(hourAgo)
    expect((await documentLastUsedAt(stale.id))?.getTime()).toBeGreaterThan(Date.now() - 60 * 1000)
  })

  it('writes an item once a day from one process, even when its stamp is cleared', async () => {
    const doc = await seedDocument()
    recordContentUse({ documentIds: [doc.id] })
    await flushContentUse()
    expect(await documentLastUsedAt(doc.id)).toBeInstanceOf(Date)
    await db.update(document).set({ lastUsedAt: null }).where(eq(document.id, doc.id))
    recordContentUse({ documentIds: [doc.id] })
    await flushContentUse()
    expect(await documentLastUsedAt(doc.id)).toBeNull()
  })

  it('skips a row another transaction holds without waiting, and stamps it on its next use', async () => {
    const doc = await seedDocument()
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let locked = () => {}
    const isLocked = new Promise<void>((resolve) => {
      locked = resolve
    })
    const holder = db.transaction(async (tx) => {
      await tx.execute(sql`SELECT 1 FROM ${document} WHERE ${document.id} = ${doc.id} FOR UPDATE`)
      locked()
      await released
    })
    await isLocked
    const startedAt = Date.now()
    recordContentUse({ documentIds: [doc.id] })
    await flushContentUse()
    expect(Date.now() - startedAt).toBeLessThan(2_000)
    release()
    await holder
    expect(await documentLastUsedAt(doc.id)).toBeNull()

    recordContentUse({ documentIds: [doc.id] })
    await flushContentUse()
    expect(await documentLastUsedAt(doc.id)).toBeInstanceOf(Date)
  })

  it('never throws into the caller when the write fails, and retries on the next use', async () => {
    const file = await seedFile()
    const failing = vi.spyOn(db, 'transaction').mockRejectedValueOnce(new Error('database down'))
    expect(() => recordContentUse({ fileIds: [file.id] })).not.toThrow()
    await expect(flushContentUse()).resolves.toBeUndefined()
    failing.mockRestore()
    expect(await fileLastUsedAt(file.id)).toBeNull()

    recordContentUse({ fileIds: [file.id] })
    await flushContentUse()
    expect(await fileLastUsedAt(file.id)).toBeInstanceOf(Date)
  })

  it('stores when tracking started once, whichever process writes first', async () => {
    recordContentUse({ fileIds: [(await seedFile()).id] })
    await flushContentUse()
    const [first] = await db.select().from(contentUseTracking)
    expect(first?.trackingStartedAt).toBeInstanceOf(Date)

    vi.resetModules()
    const fresh = await import('@/lib/content-use/record')
    fresh.recordContentUse({ fileIds: [(await seedFile()).id] })
    await fresh.flushContentUse()
    const rows = await db.select().from(contentUseTracking)
    expect(rows).toEqual([first])
  })
})
