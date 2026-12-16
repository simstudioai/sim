/**
 * Content-use stamps against real PostgreSQL: each target is stamped in its side table by id or
 * storage key, at most once a day, routed by storage context, without waiting on an update to the
 * parent row, without failing the caller when the write fails, and with the tracking start written
 * once.
 */
import { db } from '@sim/db'
import {
  contentUseTracking,
  document,
  documentLastUsed,
  knowledgeBase,
  organization,
  user,
  workspace,
  workspaceFileLastUsed,
  workspaceFiles,
} from '@sim/db/schema'
import { deleteWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, describe, expect, it, vi } from 'vitest'
import { flushContentUse, recordContentUse, recordStorageKeyUse } from '@/lib/content-use/record'
import {
  createKnowledgeAclFixtureIds,
  seedKnowledgeAclFixture,
} from '@/lib/knowledge/__integration__/seed-source-access-fixture'

const ids = createKnowledgeAclFixtureIds()
const seeded = seedKnowledgeAclFixture(ids)
const HOUR_MS = 60 * 60 * 1000
const DAY_MS = 24 * HOUR_MS

async function seedDocument(lastUsedAt?: Date) {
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
  })
  if (lastUsedAt) await db.insert(documentLastUsed).values({ documentId: id, lastUsedAt })
  return { id, storageKey }
}

async function seedFile(context: 'workspace' | 'execution' = 'workspace') {
  await seeded
  const id = generateId()
  const key = `${context}/${ids.workspaceId}/${id}/notes.txt`
  await db.insert(workspaceFiles).values({
    id,
    userId: ids.aliceId,
    workspaceId: ids.workspaceId,
    context,
    key,
    originalName: `${id}.txt`,
    contentType: 'text/plain',
    sizeBytes: 1,
  })
  return { id, key }
}

async function documentLastUsedAt(id: string) {
  const [row] = await db
    .select({ lastUsedAt: documentLastUsed.lastUsedAt })
    .from(documentLastUsed)
    .where(eq(documentLastUsed.documentId, id))
  return row?.lastUsedAt ?? null
}

async function fileLastUsedAt(id: string) {
  const [row] = await db
    .select({ lastUsedAt: workspaceFileLastUsed.lastUsedAt })
    .from(workspaceFileLastUsed)
    .where(eq(workspaceFileLastUsed.fileId, id))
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

  it('stamps a file a project owns', async () => {
    await seeded
    const [owner] = await db
      .select({ projectId: workspace.projectId })
      .from(workspace)
      .where(eq(workspace.id, ids.workspaceId))
    if (!owner?.projectId) throw new Error('The fixture workspace has no project')
    const id = generateId()
    await db.insert(workspaceFiles).values({
      id,
      userId: ids.aliceId,
      projectId: owner.projectId,
      context: 'project',
      key: `project/${owner.projectId}/${id}/notes.txt`,
      originalName: `${id}.txt`,
      contentType: 'text/plain',
      sizeBytes: 1,
    })
    recordContentUse({ fileIds: [id] })
    await flushContentUse()
    const stamped = await fileLastUsedAt(id)
    await db.delete(workspaceFiles).where(eq(workspaceFiles.id, id))
    expect(stamped).toBeInstanceOf(Date)
  })

  it('routes a storage key by its context and ignores any other context', async () => {
    const workspaceFile = await seedFile()
    const executionFile = await seedFile('execution')
    recordStorageKeyUse('workspace', workspaceFile.key)
    recordStorageKeyUse('execution', executionFile.key)
    await flushContentUse()
    expect(await fileLastUsedAt(workspaceFile.id)).toBeInstanceOf(Date)
    expect(await fileLastUsedAt(executionFile.id)).toBeNull()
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

  it('writes an item once a day from one process, even when its stamp is removed', async () => {
    const doc = await seedDocument()
    recordContentUse({ documentIds: [doc.id] })
    await flushContentUse()
    expect(await documentLastUsedAt(doc.id)).toBeInstanceOf(Date)
    await db.delete(documentLastUsed).where(eq(documentLastUsed.documentId, doc.id))
    recordContentUse({ documentIds: [doc.id] })
    await flushContentUse()
    expect(await documentLastUsedAt(doc.id)).toBeNull()
  })

  it('looks a fresh stamp up again once it turns a day old, not a day after it was read', async () => {
    const start = Date.now()
    const doc = await seedDocument(new Date(start - 23 * HOUR_MS))
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    try {
      recordContentUse({ documentIds: [doc.id] })
      await flushContentUse()
      vi.setSystemTime(start + 2 * HOUR_MS)
      // The database's clock moves on by the same two hours.
      await db
        .update(documentLastUsed)
        .set({ lastUsedAt: new Date(start - 25 * HOUR_MS) })
        .where(eq(documentLastUsed.documentId, doc.id))
      recordContentUse({ documentIds: [doc.id] })
      await flushContentUse()
    } finally {
      vi.useRealTimers()
    }
    expect((await documentLastUsedAt(doc.id))?.getTime()).toBeGreaterThan(Date.now() - 60 * 1000)
  })

  it('does not look up an id that names nothing again', async () => {
    const missing = generateId()
    recordContentUse({ fileIds: [missing] })
    await flushContentUse()
    const writes = vi.spyOn(db, 'transaction')
    recordContentUse({ fileIds: [missing] })
    await flushContentUse()
    expect(writes).not.toHaveBeenCalled()
    writes.mockRestore()
  })

  it('stamps a document while another transaction is updating it', async () => {
    const doc = await seedDocument()
    let release = () => {}
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    let updating = () => {}
    const isUpdating = new Promise<void>((resolve) => {
      updating = resolve
    })
    const holder = db.transaction(async (tx) => {
      await tx.update(document).set({ chunkCount: 2 }).where(eq(document.id, doc.id))
      updating()
      await released
    })
    await isUpdating
    const startedAt = Date.now()
    recordContentUse({ documentIds: [doc.id] })
    await flushContentUse()
    expect(Date.now() - startedAt).toBeLessThan(2_000)
    expect(await documentLastUsedAt(doc.id)).toBeInstanceOf(Date)
    release()
    await holder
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

  it('removes the stamp with the document or file it belongs to', async () => {
    const doc = await seedDocument()
    const file = await seedFile()
    recordContentUse({ documentIds: [doc.id], fileIds: [file.id] })
    await flushContentUse()
    await db.delete(document).where(eq(document.id, doc.id))
    await db.delete(workspaceFiles).where(eq(workspaceFiles.id, file.id))
    expect(await documentLastUsedAt(doc.id)).toBeNull()
    expect(await fileLastUsedAt(file.id)).toBeNull()
  })

  it('keeps stamps pending until the tracking start is stored', async () => {
    const file = await seedFile()
    // A new process, whose tracking start is not stored yet.
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('sim.content-use')]
    const failing = vi.spyOn(db, 'insert').mockImplementationOnce(() => {
      throw new Error('database down')
    })
    recordContentUse({ fileIds: [file.id] })
    await flushContentUse()
    failing.mockRestore()
    expect(await fileLastUsedAt(file.id)).toBeNull()

    await flushContentUse()
    expect(await fileLastUsedAt(file.id)).toBeInstanceOf(Date)
  })

  it('stores when tracking started once, whichever process writes first', async () => {
    recordContentUse({ fileIds: [(await seedFile()).id] })
    await flushContentUse()
    const [first] = await db.select().from(contentUseTracking)
    expect(first?.trackingStartedAt).toBeInstanceOf(Date)

    // A new process starts with no recorder state of its own.
    delete (globalThis as Record<symbol, unknown>)[Symbol.for('sim.content-use')]
    recordContentUse({ fileIds: [(await seedFile()).id] })
    await flushContentUse()
    const rows = await db.select().from(contentUseTracking)
    expect(rows).toEqual([first])
  })
})
