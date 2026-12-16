/**
 * Imported documents as files, on real PostgreSQL and storage: Glean's changes reach a file nobody
 * touched, and never a word the person wrote.
 */
import { db } from '@sim/db'
import {
  folder,
  outboxEvent,
  workspace,
  workspaceFiles,
  workspaceFileVersion,
} from '@sim/db/schema'
import { eq, sql } from 'drizzle-orm'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return storage.root
  },
}))
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))

import { buildFileDocSeed } from '@/lib/collab-doc/seed'
import { GLEAN_IMPORT_STAGED_FILE_EVENT } from '@/lib/glean/import/events'
import { deleteUnusedBytes } from '@/lib/glean/import/files/staging'
import { gleanFileWriter } from '@/lib/glean/import/files/writer'
import {
  addPerson,
  document,
  FakeGlean,
  filesIn,
  importOf,
  itemsOf,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import { workOnRun } from '@/lib/glean/import/run'
import { GleanRunLostError, startRun } from '@/lib/glean/import/runs'
import type { GleanArtifactItem } from '@/lib/glean/types'
import {
  deleteWorkspaceFile,
  renameWorkspaceFile,
  updateWorkspaceFileContent,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT } from '@/lib/uploads/contexts/workspace/file-outbox-events'

withGleanFixtures(storage)

let glean: FakeGlean
let person: Awaited<ReturnType<typeof addPerson>>
let workspaceId: string

beforeEach(async () => {
  glean = new FakeGlean()
  wiring.source = glean
  wiring.kinds = [importWith(gleanFileWriter)]
  person = await addPerson()
  if (!person.workspaceId) throw new Error('The person has no workspace')
  workspaceId = person.workspaceId
})

/** Imports Glean as it now is, and answers with the files that leaves. */
async function importNow(...items: GleanArtifactItem[]) {
  glean.items = items
  const { run } = await startRun(person, 'manual')
  await workOnRun(run.id)
  return filesIn(workspaceId)
}

const doc = (body: string, values: Parameters<typeof document>[1] = {}) =>
  document('doc', { title: 'Plan', body, ...values })

const edit = (fileId: string, text: string) =>
  updateWorkspaceFileContent(workspaceId, fileId, person.userId, Buffer.from(text), undefined, {
    version: { source: 'user', authorUserId: person.userId },
    syncLiveDoc: false,
  })

const versionCount = (fileId: string) =>
  db.$count(workspaceFileVersion, eq(workspaceFileVersion.fileId, fileId))

const texts = (files: { name: string; text: string }[]) =>
  Object.fromEntries(files.map(({ name, text }) => [name, text.trim()]))

describe('a document that changes in Glean', () => {
  it('becomes a new version of the file nobody touched, though it was renamed', async () => {
    const [file] = await importNow(doc('one'))
    await renameWorkspaceFile(workspaceId, file.id, 'My plan.md')

    const files = await importNow(doc('two'))

    expect(files).toMatchObject([{ id: file.id, name: 'My plan.md', text: 'two\n' }])
    const versions = await versionCount(file.id)
    expect(versions).toBe(2)
  })

  it('is left as it is when only its place in Glean changed', async () => {
    const before = await importNow(doc('one'))
    const versions = await versionCount(before[0].id)

    expect(await importNow(doc('one', { versionKey: 'moved' }))).toEqual(before)

    expect(await versionCount(before[0].id)).toBe(versions)
    expect((await itemsOf(person)).doc.pending).toBe(false)
  })

  it('goes beside a file the person edited, and later into that copy', async () => {
    const [file] = await importNow(doc('one'))
    await edit(file.id, 'my words')

    expect(texts(await importNow(doc('two')))).toEqual({
      'Plan.md': 'my words',
      'Plan (from Glean).md': 'two',
    })
    expect((await itemsOf(person)).doc).toMatchObject({
      status: 'imported',
      reason: 'edited_in_sim',
    })
    expect(texts(await importNow(doc('three')))).toEqual({
      'Plan.md': 'my words',
      'Plan (from Glean).md': 'three',
    })
  })

  it('leaves an edited copy alone too, and does not bring back a deleted one', async () => {
    const [file] = await importNow(doc('one'))
    await edit(file.id, 'my words')
    const files = await importNow(doc('two'))
    const copy = files.find(({ id }) => id !== file.id)
    if (!copy) throw new Error('There is no copy')
    await edit(copy.id, 'also mine')

    expect(texts(await importNow(doc('three')))).toEqual({
      'Plan.md': 'my words',
      'Plan (from Glean).md': 'also mine',
    })

    await deleteWorkspaceFile(workspaceId, copy.id)
    expect(texts(await importNow(doc('four')))).toEqual({ 'Plan.md': 'my words' })
  })

  it('does not overwrite a file that is open and may hold unsaved words', async () => {
    const [file] = await importNow(doc('one'))
    await buildFileDocSeed(workspaceId, file.id)

    const files = await importNow(doc('two'))
    expect(texts(files)).toEqual({ 'Plan.md': 'one', 'Plan (from Glean).md': 'two' })

    const copy = files.find(({ id }) => id !== file.id)
    if (!copy) throw new Error('There is no copy')
    await buildFileDocSeed(workspaceId, copy.id)
    expect(texts(await importNow(doc('three')))).toEqual({
      'Plan.md': 'one',
      'Plan (from Glean).md': 'two',
      'Plan (from Glean) (1).md': 'three',
    })
  })

  it('follows Glean back to what it said before, in the copy', async () => {
    const [file] = await importNow(doc('one'))
    await edit(file.id, 'my words')
    await importNow(doc('two'))

    expect(texts(await importNow(doc('one', { versionKey: 'back' })))).toEqual({
      'Plan.md': 'my words',
      'Plan (from Glean).md': 'one',
    })
  })

  it('follows Glean back in the copy while the file is open and may hold unsaved words', async () => {
    const [file] = await importNow(doc('one'))
    await buildFileDocSeed(workspaceId, file.id)
    await importNow(doc('two'))

    expect(texts(await importNow(doc('one', { versionKey: 'back' })))).toEqual({
      'Plan.md': 'one',
      'Plan (from Glean).md': 'one',
    })
  })

  it('never loses an edit that lands while the new version is being brought', async () => {
    const [file] = await importNow(doc('one'))
    glean.beforeRead = async () => {
      await edit(file.id, 'just now')
    }

    expect(texts(await importNow(doc('two')))).toEqual({
      'Plan.md': 'just now',
      'Plan (from Glean).md': 'two',
    })
  })
})

describe('a document deleted in Sim', () => {
  it('stays deleted whatever Glean does with it', async () => {
    const [file] = await importNow(doc('one'))
    await deleteWorkspaceFile(workspaceId, file.id)

    expect(await importNow(doc('two'))).toEqual([])
    expect((await itemsOf(person)).doc.status).toBe('deleted_in_sim')
    expect(await importNow(doc('three'))).toEqual([])
    expect(glean.reads).toHaveLength(2)
  })
})

describe('the folder', () => {
  it('is the import’s own, is followed when renamed, and is made again when deleted', async () => {
    const taken = await db.transaction(async (tx) => {
      const { createFileFolderRow } = await import(
        '@/lib/uploads/contexts/workspace/file-folder-manager'
      )
      const owner = { entityType: 'workspace' as const, entityId: workspaceId }
      return createFileFolderRow({ owner, userId: person.userId, name: 'From Glean' }, tx)
    })
    await importNow(doc('one'))
    const made = (await importOf(person)).destinations.root
    expect(made).not.toBe(taken.id)

    await db.update(folder).set({ name: 'Old wiki' }).where(eq(folder.id, made))
    const renamed = await importNow(doc('one'), document('second'))
    expect(renamed.map((file) => file.folder)).toEqual(['Old wiki', 'Old wiki'])

    await db.update(folder).set({ deletedAt: new Date() }).where(eq(folder.id, made))
    await importNow(doc('one'), document('second'), document('third'))
    expect((await importOf(person)).destinations.root).not.toBe(made)
    expect((await itemsOf(person)).third.status).toBe('imported')
  })
})

describe('a document Glean gives as a file', () => {
  const slides = (bytes: string, comments: GleanArtifactItem['comments'] = []) =>
    ({
      ...document('deck', { title: 'Kickoff', artifactType: 'slide' }),
      versionKey: `${bytes}:${comments?.length}`,
      body: undefined,
      file: {
        bytes: Buffer.from(bytes),
        fileName: 'export.pptx',
        mimeType: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      },
      comments,
    }) satisfies GleanArtifactItem
  const comment = { author: 'Ada', text: 'Looks good', threadId: 't1' }

  it('keeps its comments beside it, which follow the same rules on their own', async () => {
    const files = await importNow(slides('v1', [comment]))
    expect(files.map(({ name }) => name)).toEqual(['Kickoff - comments.md', 'Kickoff.pptx'])
    expect(files[0].text).toContain('Looks good')
    await edit(files[0].id, 'my notes')

    const after = await importNow(slides('v1', [comment, { ...comment, text: 'Ship it' }]))

    expect(after.map(({ name }) => name)).toEqual([
      'Kickoff - comments (from Glean).md',
      'Kickoff - comments.md',
      'Kickoff.pptx',
    ])
    expect(after[0].text).toContain('Ship it')
    expect(after[1].text).toBe('my notes')
    expect(after[2].text).toBe('v1')
  })

  it('no longer says its comments are missing once they come over', async () => {
    await importNow({ ...slides('v1'), versionKey: 'unread', comments: undefined })
    expect((await itemsOf(person)).deck.notes).toEqual(['comments_missing'])

    const [file] = await importNow(slides('v1'))
    expect((await itemsOf(person)).deck.notes).toEqual([])

    await edit(file.id, 'my slides')
    await importNow(slides('v1', [comment]))
    const after = await importNow(slides('v2', [comment]))
    expect(texts(after)).toMatchObject({
      'Kickoff.pptx': 'my slides',
      'Kickoff (from Glean).pptx': 'v2',
    })
  })
})

describe('a document Glean has a file of only later', () => {
  const asFile: GleanArtifactItem = {
    ...doc('text'),
    versionKey: 'file',
    body: undefined,
    file: { bytes: Buffer.from('slides'), fileName: 'x.pptx', mimeType: 'application/pptx' },
  }

  it('gets the ending its new content needs', async () => {
    await importNow(doc('text'), document('other', { title: 'Other' }))

    expect(texts(await importNow(asFile, document('other', { title: 'Other' })))).toEqual({
      'Plan.pptx': 'slides',
      'Other.md': 'Body of other',
    })
  })

  it('is brought up to date under its old name where every name with that ending is taken', async () => {
    const taken = ['Plan.pptx', 'Plan (from Glean).pptx']
    const others = taken.map((title, index) => document(`other-${index}`, { title }))
    await importNow(doc('text'), ...others)
    const files = await filesIn(workspaceId)
    for (const [index, name] of taken.entries()) {
      const file = files.find(({ text }) => text.includes(`other-${index}`))
      if (!file) throw new Error('The document did not come over')
      await renameWorkspaceFile(workspaceId, file.id, name)
    }

    expect(texts(await importNow(asFile, ...others))).toMatchObject({ 'Plan.md': 'slides' })
  })

  it('gives the copy beside an edited file that ending too', async () => {
    const [file] = await importNow(doc('text'))
    await edit(file.id, 'my words')

    expect(texts(await importNow(asFile))).toEqual({
      'Plan.md': 'my words',
      'Plan (from Glean).pptx': 'slides',
    })
  })
})

describe('storage', () => {
  it('counts what the files hold, and lets go of bytes that were not needed', async () => {
    await importNow(doc('one'))
    await importNow(doc('longer than one'))
    const before = await cleanups()
    await importNow(doc('longer than one', { versionKey: 'same' }))

    const [row] = await db
      .select({ used: workspace.storageUsedBytes })
      .from(workspace)
      .where(eq(workspace.id, workspaceId))
    const [file] = await db
      .select({ size: workspaceFiles.sizeBytes })
      .from(workspaceFiles)
      .where(eq(workspaceFiles.workspaceId, workspaceId))
    expect(row.used).toBe(file.size)
    expect(await cleanups()).toBe(before + 1)
  })

  it('finds bytes a worker stored and died with, and keeps those a file came to hold', async () => {
    await importNow(doc('one', { title: 'Secret plan' }))
    glean.beforeRead = () => {}
    const died = vi.spyOn(gleanFileWriter, 'write').mockImplementation(async () => {
      throw new GleanRunLostError()
    })
    const discard = vi.spyOn(gleanFileWriter, 'discard').mockResolvedValue()
    await importNow(doc('two', { title: 'Secret plan' }))
    died.mockRestore()
    discard.mockRestore()

    const staged = (await outboxEvents(GLEAN_IMPORT_STAGED_FILE_EVENT)).filter(({ key }) =>
      key.includes(workspaceId)
    )
    expect(staged).toHaveLength(2)
    expect(staged.map(({ key }) => key).join()).not.toContain('Secret')
    for (const { key } of staged) await deleteUnusedBytes(key)

    const deleted = (await outboxEvents(WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT)).map(
      ({ key }) => key
    )
    const [held] = await db
      .select({ id: workspaceFiles.id, key: workspaceFiles.key })
      .from(workspaceFiles)
      .where(eq(workspaceFiles.workspaceId, workspaceId))
    expect(deleted).not.toContain(held.key)
    await edit(held.id, 'newer')
    const before = await cleanups()
    await deleteUnusedBytes(held.key)
    expect(await cleanups(), 'now held by the file’s history').toBe(before)
    expect(deleted).toContain(staged.find(({ key }) => key !== held.key)?.key)
  })

  it('is named after the kind of file alone, though a title can look like it has an ending', async () => {
    const files = await importNow({
      ...document('deck', { title: 'Plan.Acquisition Target' }),
      body: undefined,
      file: { bytes: Buffer.from('a deck'), fileName: 'download', mimeType: 'application/pdf' },
    })

    const [{ key }] = await db
      .select({ key: workspaceFiles.key })
      .from(workspaceFiles)
      .where(eq(workspaceFiles.id, files[0].id))
    expect(key).toMatch(/-imported\.pdf$/)
  })

  it('does not commit bytes that may have been deleted while the worker was held up', async () => {
    const now = Date.now()
    glean.beforeRead = () => {}
    const { stage } = gleanFileWriter
    const heldUp = vi.spyOn(gleanFileWriter, 'stage').mockImplementation(async (input) => {
      const staged = await stage?.(input)
      return staged ? { ...staged, stagedAt: now - 2 * 3_600_000 } : null
    })
    await importNow(doc('one'))
    heldUp.mockRestore()

    expect(await filesIn(workspaceId)).toEqual([])
    expect((await itemsOf(person)).doc.pending).toBe(true)
  })

  const outboxEvents = async (eventType: string) =>
    (
      await db
        .select({ payload: outboxEvent.payload })
        .from(outboxEvent)
        .where(eq(outboxEvent.eventType, eventType))
        .orderBy(outboxEvent.createdAt)
    ).map(({ payload }) => payload as { key: string })

  const cleanups = () =>
    db.$count(
      outboxEvent,
      sql`${outboxEvent.eventType} = ${WORKSPACE_FILE_STORAGE_CLEANUP_OUTBOX_EVENT} AND ${outboxEvent.payload} ->> 'key' LIKE ${`%${workspaceId}%`}`
    )
})
