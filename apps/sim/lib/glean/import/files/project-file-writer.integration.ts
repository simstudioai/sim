/**
 * Project files as files in the person's workspace, on real PostgreSQL and storage: word for word,
 * never over the person's own work, and never undone by an answer of Glean's that is out of date.
 */
import { beforeEach, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return storage.root
  },
}))
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))

import { projectFileWriter } from '@/lib/glean/import/files/project-file-writer'
import {
  addPerson,
  FakeGlean,
  filesIn,
  itemsOf,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import type { GleanProjectFileItem } from '@/lib/glean/types'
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
  wiring.source = glean
  wiring.kinds = [importWith(projectFileWriter)]
  person = await addPerson()
  if (!person.workspaceId) throw new Error('The person has no workspace')
  workspaceId = person.workspaceId
})

const at = (minute: number) => new Date(Date.UTC(2026, 10, 1, 9, minute))
const file = (text: string, minute: number, title = 'api (Claude Code)'): GleanProjectFileItem => ({
  kind: 'project_file',
  externalId: title,
  versionKey: text,
  title,
  ownedByCaller: true,
  updatedAt: at(minute),
  text,
})

async function importNow(...items: GleanProjectFileItem[]) {
  glean.items = items
  const { run } = await startRun(person, 'manual')
  await workOnRun(run.id)
  return filesIn(workspaceId)
}
const edit = (fileId: string, text: string) =>
  updateWorkspaceFileContent(workspaceId, fileId, person.userId, Buffer.from(text), undefined, {
    version: { source: 'user', authorUserId: person.userId },
    syncLiveDoc: false,
  })
const texts = (files: { name: string; text: string }[]) =>
  files.map(({ name, text }) => [name, text])

it('brings the text word for word, and follows it', async () => {
  expect(await importNow(file(' # Rules\r\n\n* Be brief. \n', 1))).toMatchObject([
    { folder: 'From Glean', name: 'api (Claude Code).md', text: ' # Rules\r\n\n* Be brief. \n' },
  ])
  expect(texts(await importNow(file('New', 2)))).toEqual([['api (Claude Code).md', 'New']])
})

it('keeps the person’s version with one copy beside it, which no older answer changes', async () => {
  const [{ id }] = await importNow(file('One', 1))
  await edit(id, 'Mine')
  const both = [
    ['api (Claude Code) (from Glean).md', 'Three'],
    ['api (Claude Code).md', 'Mine'],
  ]
  expect(texts(await importNow(file('Three', 3)))).toEqual(both)
  expect(texts(await importNow(file('Two', 2)))).toEqual(both)
  expect((await itemsOf(person))['api (Claude Code)']).toMatchObject({ versionKey: 'Three' })
})

it('is not undone by a listing from between what was listed and what was written', async () => {
  glean.beforeRead = () => {
    glean.items = [file('Three', 3)]
  }
  expect(texts(await importNow(file('One', 1)))).toEqual([['api (Claude Code).md', 'Three']])
  glean.beforeRead = () => {}
  expect(texts(await importNow(file('Two', 2)))).toEqual([['api (Claude Code).md', 'Three']])
})

it('stays deleted once the person deleted it, and stays once Glean no longer has it', async () => {
  const other = file('Other', 1, 'web (Cursor)')
  const [{ id }] = await importNow(file('One', 1), other)
  await deleteWorkspaceFile(workspaceId, id)
  expect(texts(await importNow(file('Two', 2), other))).toEqual([['web (Cursor).md', 'Other']])
  expect(texts(await importNow(file('Two', 2)))).toEqual([['web (Cursor).md', 'Other']])
})
