/**
 * Projects as folders in the person's workspace, each with a page of links: read over HTTP from a
 * local server that answers as Glean does, and written to real PostgreSQL and storage.
 */
import { db } from '@sim/db'
import { folder } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return storage.root
  },
}))
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))

import { FakeGlean } from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { projectWriter } from '@/lib/glean/import/files/project-writer'
import {
  addPerson,
  filesIn,
  itemsOf,
  sourceOn,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import { listItems } from '@/lib/glean/import/listing'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import {
  deleteWorkspaceFile,
  updateWorkspaceFileContent,
} from '@/lib/uploads/contexts/workspace/file-manager'

withGleanFixtures(storage)

let glean: FakeGlean
let person: Awaited<ReturnType<typeof addPerson>>
let workspaceId: string

beforeEach(async () => {
  glean = new FakeGlean()
  await glean.start()
  wiring.source = sourceOn(glean)
  wiring.kinds = [importWith(projectWriter)]
  person = await addPerson()
  if (!person.workspaceId) throw new Error('The person has no workspace')
  workspaceId = person.workspaceId
})
afterEach(() => glean.stop())

const page = (name: string) => ({
  itemType: 'URL',
  name,
  url: `https://wiki.acme.example/${name}`,
})
const project = (id: number, name: string, values: Record<string, unknown> = {}) => ({
  id,
  name,
  updateTime: '2026-03-02T09:00:00Z',
  creator: { metadata: { email: 'robin@acme.example' } },
  items: [page('plan')],
  itemCount: 1,
  ...values,
})

async function importNow(...projects: Record<string, unknown>[]) {
  glean.collections = projects
  const { run } = await startRun(person, 'manual')
  await workOnRun(run.id)
  return filesIn(workspaceId)
}
const edit = (fileId: string, text: string) =>
  updateWorkspaceFileContent(workspaceId, fileId, person.userId, Buffer.from(text), undefined, {
    version: { source: 'user', authorUserId: person.userId },
    syncLiveDoc: false,
  })
const foldersIn = async () => {
  const rows = await db
    .select({ name: folder.name, parentId: folder.parentId, id: folder.id })
    .from(folder)
    .where(and(eq(folder.workspaceId, workspaceId), isNull(folder.deletedAt)))
  const nameOf = new Map(rows.map(({ id, name }) => [id, name]))
  return rows.map(({ name, parentId }) => `${nameOf.get(parentId ?? '') ?? ''}/${name}`).sort()
}

it('brings a project as a folder of its own with a page of links', async () => {
  expect(await importNow(project(1, 'Boats', { description: 'All of them' }))).toMatchObject([
    {
      folder: 'Boats',
      name: 'Boats.md',
      text: '# Boats\n\n> All of them\n\n- [plan](https://wiki.acme.example/plan)\n',
    },
  ])
  expect(await foldersIn()).toEqual(['/From Glean', 'From Glean/Projects', 'Projects/Boats'])
})

it('follows a project into the same folder, though Glean’s date stays', async () => {
  await importNow(project(1, 'Boats'), project(2, 'Boats'))
  const files = await importNow(
    project(1, 'Boats', { items: [page('plan'), page('sails')], itemCount: 2 }),
    project(2, 'Boats')
  )
  expect(files.filter(({ text }) => text.includes('[sails]'))).toHaveLength(1)
  expect(files.map(({ name }) => name)).toEqual(['Boats.md', 'Boats.md'])
  expect((await foldersIn()).filter((path) => path.startsWith('Projects/'))).toHaveLength(2)
})

it('keeps what the person changed with a copy beside it, and what they deleted away', async () => {
  const [{ id }] = await importNow(project(1, 'Boats'))
  await edit(id, 'Mine')
  const files = await importNow(project(1, 'Boats', { items: [page('sails')] }))
  expect(files).toMatchObject([
    { folder: 'Boats', name: 'Boats (from Glean).md' },
    { folder: 'Boats', name: 'Boats.md', text: 'Mine' },
  ])
  for (const file of files) await deleteWorkspaceFile(workspaceId, file.id)
  const folders = await foldersIn()
  expect(await importNow(project(1, 'Boats', { items: [page('hulls')] }))).toEqual([])
  expect(await foldersIn(), 'no folder is made for nothing').toEqual(folders)
})

it('keeps a project when Glean lists none', async () => {
  await importNow(project(1, 'Boats'))
  expect(await importNow()).toHaveLength(1)
  expect(Object.values(await itemsOf(person))).toMatchObject([{ goneAt: null }])
})

it('tells of a project that came in part, until all of it did', async () => {
  const inPart = async () => {
    const { data } = await listItems(person, { section: 'project', filter: 'items_missing' })
    return data.map(({ title }) => title)
  }
  const [{ text }] = await importNow(project(1, 'Boats', { itemCount: 3 }))
  expect(text).toContain('2 more items')
  expect(await inPart()).toEqual(['Boats'])
  await importNow(project(1, 'Boats'))
  expect(await inPart()).toEqual([])
})
