/**
 * Imported agents as files, on real PostgreSQL and storage: which of them come over, where they
 * land, and what is left for the person to do about each.
 */
import { db } from '@sim/db'
import { sourceImportItem } from '@sim/db/schema'
import { and, eq } from 'drizzle-orm'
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
import { agentFileWriter } from '@/lib/glean/import/files/agent-writer'
import {
  addPerson,
  FakeGlean,
  filesIn,
  importOf,
  itemsOf,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import { listItems } from '@/lib/glean/import/listing'
import { readReport } from '@/lib/glean/import/report'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import { changeSelection } from '@/lib/glean/import/selection'
import type { GleanAgentItem } from '@/lib/glean/types'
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
  wiring.kinds = [importWith(agentFileWriter)]
  person = await addPerson()
  if (!person.workspaceId) throw new Error('The person has no workspace')
  workspaceId = person.workspaceId
})

function agent(
  externalId: string,
  { instructions, ...values }: Partial<GleanAgentItem> & { instructions?: string } = {}
): GleanAgentItem {
  return {
    kind: 'agent',
    externalId,
    versionKey: JSON.stringify([instructions, values.leftOut]),
    title: `Agent ${externalId}`,
    ownedByCaller: true,
    current: { instructions, skills: [], dependencies: [], toolsets: [], subagents: [] },
    neverPublished: false,
    schemas: { inputs: [], toolNames: [] },
    leftOut: [],
    ...values,
  }
}

async function importNow(...items: GleanAgentItem[]) {
  glean.items = items
  const { run } = await startRun(person, 'manual')
  await workOnRun(run.id)
  return filesIn(workspaceId)
}

async function look(...items: GleanAgentItem[]) {
  glean.items = items
  const { run } = await startRun(person, 'preview')
  await workOnRun(run.id)
  return itemsOf(person)
}

const tick = async (externalId: string, selected: boolean) => {
  const { [externalId]: item } = await itemsOf(person)
  await changeSelection(person, { items: [{ id: item.id, selected }] })
}
const edit = (fileId: string, text: string) =>
  updateWorkspaceFileContent(workspaceId, fileId, person.userId, Buffer.from(text), undefined, {
    version: { source: 'user', authorUserId: person.userId },
    syncLiveDoc: false,
  })
const leftToDo = async () =>
  Object.fromEntries(
    (await readReport(person)).whatsLeft.map(({ action, count }) => [action, count])
  )
const shared = (id: string, values: Parameters<typeof agent>[1] = {}) =>
  agent(id, { instructions: 'Plan.', ...values, ownedByCaller: false })
const own = (id: string, values: Parameters<typeof agent>[1] = {}) =>
  agent(id, { instructions: 'Plan.', ...values })

describe('which agents come over', () => {
  it('is the person’s own, and of the shared ones those they tick', async () => {
    const all = [own('mine'), shared('kims'), shared('others')]
    const items = await look(...all)
    expect(Object.values(items).map(({ section, selected }) => [section, selected])).toEqual([
      ['shared_agent', false],
      ['agent', true],
      ['shared_agent', false],
    ])
    await tick('kims', true)

    const files = await importNow(...all)
    expect(files.map(({ name, folder }) => [name, folder])).toEqual([
      ['Agent kims.md', 'Shared with you'],
      ['Agent mine.md', 'From Glean'],
    ])
    expect(await leftToDo()).toEqual({ rebuild_agent: 2 })
  })

  it('is every shared one once the person ticks them all, new ones too', async () => {
    await look(shared('a'))
    await changeSelection(person, {
      sections: [{ section: 'shared_agent', mode: 'all_except_excluded' }],
    })
    expect(await importNow(shared('a'), shared('b'))).toHaveLength(2)
  })

  it('says when Sim could not tell which are the person’s own', async () => {
    glean.changeDiscovery = (result) => ({ ...result, ownersUnknown: true })
    await look(shared('a'))
    const unknown = async () =>
      (await readReport(person)).sections
        .filter(({ ownersUnknown }) => ownersUnknown)
        .map(({ section }) => section)
    expect(await unknown()).toEqual(['shared_agent'])
    glean.changeDiscovery = (result) => result
    await look(own('a'))
    expect(await unknown()).toEqual([])
  })
})

describe('an agent found to be the person’s own after all', () => {
  it('is ticked when they never chose for it', async () => {
    await look(shared('a'))
    const files = await importNow(own('a'))
    expect(files).toMatchObject([{ name: 'Agent a.md', folder: 'From Glean' }])
  })

  it('stays unticked when that was their doing', async () => {
    await look(shared('a'))
    await tick('a', true)
    await importNow(shared('a'))
    await tick('a', false)
    const [before] = await importNow(own('a', { instructions: 'Plan better.' }))
    expect(before.text).toContain('Plan.')
    expect((await itemsOf(person)).a).toMatchObject({ section: 'agent', selected: false })
  })

  it('starts unticked when they want no new agents of their own', async () => {
    await look(shared('a'), own('b'))
    await changeSelection(person, { sections: [{ section: 'agent', mode: 'only_selected' }] })
    expect((await look(own('a'), own('b'))).a.selected).toBe(false)
  })

  it('stays deleted when its file was', async () => {
    await look(shared('a'))
    await tick('a', true)
    const [file] = await importNow(shared('a'))
    await deleteWorkspaceFile(workspaceId, file.id)
    await importNow(shared('a', { instructions: 'Two.' }))
    expect(await importNow(own('a', { instructions: 'Three.' }))).toEqual([])
    expect((await itemsOf(person)).a.status).toBe('deleted_in_sim')
  })

  it('keeps its one file, there and back', async () => {
    await look(shared('a'))
    await tick('a', true)
    const before = await importNow(shared('a'))
    expect(await importNow(own('a'))).toEqual(before)
    expect(await importNow(shared('a'))).toEqual(before)
    const [updated, ...more] = await importNow(shared('a', { instructions: 'Plan better.' }))
    expect(more).toEqual([])
    expect(updated.id).toBe(before[0].id)
    expect(updated.text).toContain('Plan better.')
  })
})

describe('an agent without its instructions', () => {
  it('asks for them until someone works on its file, which is then theirs', async () => {
    const [file] = await importNow(agent('a'), own('b'))
    expect(await leftToDo()).toEqual({ rebuild_agent: 1, copy_instructions: 1 })
    const { data } = await listItems(person, { section: 'agent', filter: 'needs_instructions' })
    expect(data.map(({ simObjectId }) => simObjectId)).toEqual([file.id])

    await buildFileDocSeed(workspaceId, file.id)
    expect(await leftToDo(), 'opened only').toEqual({ rebuild_agent: 1, copy_instructions: 1 })

    await edit(file.id, 'Pasted steps')
    expect(await leftToDo()).toEqual({ rebuild_agent: 2 })

    const files = await importNow(agent('a', { leftOut: ['changed'] }), own('b'))
    expect(files.find(({ id }) => id === file.id)?.text).toBe('Pasted steps')
    expect(files.map(({ name }) => name)).toContain('Agent a (from Glean).md')
    expect(await leftToDo()).toEqual({ rebuild_agent: 2 })
  })

  it('asks no more once Glean gives them, in its file or in a copy beside it', async () => {
    const files = await importNow(agent('opened'), agent('untouched'))
    await buildFileDocSeed(workspaceId, files[0].id)
    const after = await importNow(own('opened'), own('untouched'))
    expect(after).toHaveLength(3)
    expect(await leftToDo()).toEqual({ rebuild_agent: 2 })
  })

  it('does not ask for what the file beside a copy already has', async () => {
    const [file] = await importNow(own('a'))
    await buildFileDocSeed(workspaceId, file.id)
    expect(await importNow(agent('a'))).toHaveLength(2)
    expect(await leftToDo()).toEqual({ rebuild_agent: 1 })
  })

  it('does not ask once its file is deleted', async () => {
    const [file] = await importNow(agent('a'))
    await deleteWorkspaceFile(workspaceId, file.id)
    expect(await leftToDo()).toEqual({})
  })
})

it('gives two agents with one name a file each', async () => {
  const files = await importNow(own('a', { title: 'Twin' }), own('b', { title: 'Twin' }))
  expect(new Set(files.map(({ name }) => name)).size).toBe(2)
  const run = await importOf(person)
  const rows = await db.$count(
    sourceImportItem,
    and(eq(sourceImportItem.importId, run.id), eq(sourceImportItem.status, 'imported'))
  )
  expect(rows).toBe(2)
})
