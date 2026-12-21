/**
 * Imported agents as files, on real PostgreSQL and storage: which of them come over, where they
 * land, and what is left for the person to do about each.
 */
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))

import { buildFileDocSeed } from '@/lib/collab-doc/seed'
import { agentFileWriter } from '@/lib/glean/import/files/agent-writer'
import {
  addPerson,
  editFile,
  FakeGlean,
  filesIn,
  itemsOf,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import { listItems } from '@/lib/glean/import/listing'
import { readReport } from '@/lib/glean/import/report'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import { changeSelection } from '@/lib/glean/import/selection'
import { finishStep } from '@/lib/glean/import/steps'
import type { GleanAgentItem } from '@/lib/glean/types'
import { deleteWorkspaceFile } from '@/lib/uploads/contexts/workspace/file-manager'

withGleanFixtures()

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
    // Whose it is is not part of it, so that a move alone is no new version.
    versionKey: JSON.stringify([instructions, { ...values, ownedByCaller: undefined }]),
    title: `Agent ${externalId}`,
    ownedByCaller: true,
    current: { instructions, skills: [], dependencies: [], toolsets: [], subagents: [] },
    neverPublished: false,
    draftRefused: false,
    owner: { name: 'Robin Vale' },
    schemas: { inputs: [], toolNames: [] },
    leftOut: [],
    ...values,
  }
}

async function runWith(trigger: 'manual' | 'preview', items: GleanAgentItem[]) {
  glean.items = items
  const { run } = await startRun(person, trigger)
  await workOnRun(run.id)
}

async function importNow(...items: GleanAgentItem[]) {
  await runWith('manual', items)
  return filesIn(workspaceId)
}

async function look(...items: GleanAgentItem[]) {
  await runWith('preview', items)
  return itemsOf(person)
}

const tick = async (externalId: string, selected: boolean) => {
  const { [externalId]: item } = await itemsOf(person)
  await changeSelection(person, { items: [{ id: item.id, selected }] })
}
const edit = (fileId: string, text: string) => editFile(person, workspaceId, fileId, text)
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

  it('stays unticked when they unticked it before any import, on either side', async () => {
    /** One stays ticked: without any, the section would want no new agents at all. */
    const rest = own('c')
    await look(shared('a'), own('b'), rest)
    await tick('a', true)
    await tick('a', false)
    await tick('b', false)
    await look(shared('a'), shared('b'), rest)
    const items = await look(own('a'), own('b'), rest)
    expect([items.a, items.b].map(({ section, selected }) => [section, selected])).toEqual([
      ['agent', false],
      ['agent', false],
    ])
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
    const link = { sourceUrl: 'https://acme.example/chat/agents/a' }
    const before = await importNow(shared('a', link))
    // Opened, so that anything new in the file would go into a copy beside it.
    await buildFileDocSeed(workspaceId, before[0].id)
    expect(await importNow(own('a', { ...link, versionKey: 'own' }))).toEqual(before)
    expect((await look(shared('a', { versionKey: 'shared' }))).a.sourceUrl).toBe(link.sourceUrl)
  })

  it('goes on being updated from Glean on either side', async () => {
    await look(shared('a'))
    await tick('a', true)
    const before = await importNow(shared('a'))
    await importNow(own('a'))
    const [updated, ...more] = await importNow(shared('a', { instructions: 'Plan better.' }))
    expect(more).toEqual([])
    expect(updated.id).toBe(before[0].id)
    expect(updated.text).toContain('Plan better.')
  })
})

describe('an agent without its instructions', () => {
  it('asks for them until someone works on its file, which is then theirs', async () => {
    const [file] = await importNow(agent('a'), own('b'))
    expect(await leftToDo()).toEqual({ rebuild_agent: 1, export_agent: 1 })
    const { data } = await listItems(person, { section: 'agent', filter: 'export_agent' })
    expect(data.map(({ simObjectId }) => simObjectId)).toEqual([file.id])

    await buildFileDocSeed(workspaceId, file.id)
    expect(await leftToDo(), 'opened only').toEqual({ rebuild_agent: 1, export_agent: 1 })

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

  it('keeps the ones Sim has when Glean later gives only a summary', async () => {
    const before = await importNow(own('untouched'), own('opened'))
    await buildFileDocSeed(workspaceId, before[0].id)
    expect(await importNow(agent('untouched'), agent('opened'))).toEqual(before)
    expect(await leftToDo()).toEqual({ rebuild_agent: 2 })
    const after = await importNow(
      own('untouched', { instructions: 'Plan better.' }),
      agent('opened')
    )
    expect(after.find(({ name }) => name === 'Agent untouched.md')?.text).toContain('Plan better.')
  })

  it('asks no more for an export once Glean no longer has the agent', async () => {
    await importNow(agent('a'), own('b'))
    await importNow(own('b'))
    expect(await leftToDo()).toEqual({ rebuild_agent: 2 })
  })

  it('does not ask once its file is deleted', async () => {
    const [file] = await importNow(agent('a'))
    await deleteWorkspaceFile(workspaceId, file.id)
    expect(await leftToDo()).toEqual({})
  })
})

it('tells the listing which agents are ticked, so that it looks closer at those', async () => {
  const told: string[][] = []
  glean.beforeDiscover = async (_, { ticked }) => {
    told.push([...((await ticked?.()) ?? [])].sort())
  }
  await look(own('a'), shared('b'), shared('c'))
  await tick('c', true)
  await look(own('a'), shared('b'), shared('c'))
  expect(told).toEqual([[], ['a', 'c']])
})

describe('a step the person is done with', () => {
  const seen = async (externalId: string) => {
    const pages = await Promise.all(
      (['agent', 'shared_agent'] as const).map((section) => listItems(person, { section }))
    )
    const { [externalId]: item } = await itemsOf(person)
    const row = pages.flatMap(({ data }) => data).find(({ id }) => id === item.id)
    if (!row?.version) throw new Error('The agent has not come over')
    return { itemId: row.id, version: row.version }
  }
  const finish = async (externalId: string, completedStep: 'export_agent' | 'rebuild_agent') =>
    finishStep(person, { ...(await seen(externalId)), completedStep })

  it('leaves its list, and an exported agent is then to be rebuilt', async () => {
    const before = await importNow(agent('a'), own('b'))
    const item = async () => {
      const { notes, updatedAt, ...rest } = (await itemsOf(person)).a
      return rest
    }
    const unchanged = await item()

    await finish('a', 'export_agent')
    await finish('a', 'export_agent')
    expect(await leftToDo()).toEqual({ rebuild_agent: 2 })
    await finish('a', 'rebuild_agent')
    expect(await leftToDo()).toEqual({ rebuild_agent: 1 })
    const { data } = await listItems(person, { section: 'agent', filter: 'rebuild_agent' })
    expect(data.map(({ title }) => title)).toEqual(['Agent b'])
    await finish('b', 'rebuild_agent')
    expect(await leftToDo()).toEqual({})

    expect(await item()).toEqual(unchanged)
    expect(await filesIn(workspaceId)).toEqual(before)
  })

  it('stays done until a run writes a new version from Glean', async () => {
    await importNow(agent('a'))
    await finish('a', 'export_agent')
    await finish('a', 'rebuild_agent')
    await importNow(agent('a'))
    await importNow(agent('a', { versionKey: 'same file' }))
    expect(await leftToDo()).toEqual({})

    await importNow(agent('a', { leftOut: ['changed'] }))
    expect(await leftToDo()).toEqual({ export_agent: 1 })
  })

  it('stays rebuilt when Glean has the agent again', async () => {
    await importNow(agent('a'), own('b'))
    await importNow(own('b'))
    await finish('a', 'rebuild_agent')
    await importNow(agent('a'), own('b'))
    expect((await itemsOf(person)).a.goneAt).toBeNull()
    expect(await leftToDo()).toEqual({ rebuild_agent: 1 })
  })

  it('comes back with a newer version beside an edited file', async () => {
    const [file] = await importNow(own('a'))
    await edit(file.id, 'My notes')
    await finish('a', 'rebuild_agent')
    expect(await importNow(own('a', { instructions: 'Two.' }))).toHaveLength(2)
    expect(await leftToDo()).toEqual({ rebuild_agent: 1 })
  })

  it('is not taken for a version the person has not seen, in the file or in a copy', async () => {
    const [file] = await importNow(own('a'))
    const first = await seen('a')
    await importNow(own('a', { versionKey: 'same file' }))
    expect(await seen('a'), 'nothing was written').toEqual(first)

    await importNow(own('a', { instructions: 'Two.' }))
    const old = { completedStep: 'rebuild_agent' as const }
    await expect(finishStep(person, { ...first, ...old })).rejects.toMatchObject({
      code: 'conflict',
    })
    const second = await seen('a')
    await edit(file.id, 'My notes')
    expect(await seen('a'), 'an edit is no new version').toEqual(second)
    await importNow(own('a', { instructions: 'Three.' }))
    const third = await seen('a')
    await importNow(own('a', { instructions: 'Four.' }))
    for (const version of [second, third]) {
      await expect(finishStep(person, { ...version, ...old })).rejects.toMatchObject({
        code: 'conflict',
      })
    }
    expect(await leftToDo()).toEqual({ rebuild_agent: 1 })
    await finish('a', 'rebuild_agent')
    expect(await leftToDo()).toEqual({})
  })

  it('is harmless for an agent that is already off the list', async () => {
    const [file] = await importNow(agent('a'))
    await edit(file.id, 'Pasted steps')
    await finish('a', 'export_agent')
    expect(await leftToDo()).toEqual({ rebuild_agent: 1 })
    await deleteWorkspaceFile(workspaceId, file.id)
    await finish('a', 'rebuild_agent')
    expect(await leftToDo()).toEqual({})
  })
})

it('gives two agents with one name a file each', async () => {
  const files = await importNow(own('a', { title: 'Twin' }), own('b', { title: 'Twin' }))
  expect(new Set(files.map(({ name }) => name)).size).toBe(2)
  const items = Object.values(await itemsOf(person))
  expect(items.map(({ status }) => status)).toEqual(['imported', 'imported'])
})
