/**
 * Projects as files in the person's workspace, each a page of links: read over HTTP from a
 * local server that answers as Glean does, and written to real PostgreSQL and storage.
 */
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))

import { FakeGlean } from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { projectPageWriter } from '@/lib/glean/import/files/project'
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

withGleanFixtures()

let glean: FakeGlean
let person: Awaited<ReturnType<typeof addPerson>>
let workspaceId: string

beforeEach(async () => {
  glean = new FakeGlean()
  await glean.start()
  wiring.source = sourceOn(glean)
  wiring.kinds = [importWith(projectPageWriter)]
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

it('brings a project as one file of links', async () => {
  expect(await importNow(project(1, 'Boats', { description: 'All of them' }))).toMatchObject([
    {
      folder: 'Projects',
      name: 'Boats.md',
      text: '# Boats\n\n> All of them\n\n- [plan](https://wiki.acme.example/plan)\n',
    },
  ])
})

it('follows a project though Glean’s date stays, and gives one of the same name its own file', async () => {
  await importNow(project(1, 'Boats'), project(2, 'Boats'))
  const files = await importNow(
    project(1, 'Boats', { items: [page('plan'), page('sails')], itemCount: 2 }),
    project(2, 'Boats')
  )
  expect(files.filter(({ text }) => text.includes('[sails]'))).toHaveLength(1)
  expect(files.map(({ name }) => name)).toEqual(['Boats (1).md', 'Boats.md'])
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
