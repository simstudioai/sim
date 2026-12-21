/**
 * Assistant chats as files in the person's workspace: read over HTTP from a local server that
 * answers as Glean does, and written to real PostgreSQL and storage.
 */
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))

import {
  chatPage,
  type FakeChat,
  FakeGlean,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { chatFileWriter } from '@/lib/glean/import/files/chat'
import {
  addPerson,
  editFile,
  filesIn,
  itemsOf,
  sourceOn,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import { listItems } from '@/lib/glean/import/listing'
import { readReport } from '@/lib/glean/import/report'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import { deleteWorkspaceFile } from '@/lib/uploads/contexts/workspace/file-manager'

withGleanFixtures()

let glean: FakeGlean
let person: Awaited<ReturnType<typeof addPerson>>
let workspaceId: string

beforeEach(async () => {
  glean = new FakeGlean()
  await glean.start()
  wiring.source = sourceOn(glean)
  wiring.kinds = [importWith(chatFileWriter)]
  person = await addPerson()
  if (!person.workspaceId) throw new Error('The person has no workspace')
  workspaceId = person.workspaceId
})
afterEach(() => glean.stop())

/** A chat of so many questions, one each minute, and their answers. */
function chat(id: string, turns: number, values: Partial<FakeChat> = {}): FakeChat {
  const messages = Array.from({ length: turns }, (_, index) => {
    const time = (second: string) => `2026-03-04 09:0${index}:${second}.5 +0000 UTC`
    return [
      { role: 'user', content: `Question ${index + 1}`, message_type: 'CONTENT', ts: time('00') },
      { role: 'assistant', content: 'Reading', message_type: 'UPDATE', ts: time('10') },
      {
        role: 'assistant',
        content: `Answer ${index + 1}`,
        message_type: 'CONTENT',
        ts: time('20'),
        citations: [{ sourceDocument: { title: 'Plan', url: 'https://wiki.acme.example/plan' } }],
      },
    ]
  }).flat()
  return {
    id,
    title: 'Boats',
    updated: `2026-03-04T09:0${turns - 1}:21Z`,
    page: chatPage(id, messages),
    ...values,
  }
}

async function importNow(...chats: FakeChat[]) {
  glean.chats = chats
  const { run } = await startRun(person, 'manual')
  await workOnRun(run.id)
  return filesIn(workspaceId)
}
const edit = (fileId: string, text: string) => editFile(person, workspaceId, fileId, text)
async function unsure() {
  const { sections } = await readReport(person)
  const { data } = await listItems(person, { section: 'chat', filter: 'end_unsure', limit: 10 })
  const notes = sections.find(({ section }) => section === 'chat')?.notes
  return { notes, listed: data.map(({ title }) => title) }
}

it('brings a chat as one file to read, in a folder of its own', async () => {
  expect(await importNow(chat('c1', 1))).toMatchObject([
    {
      folder: 'Chats',
      name: 'Boats.md',
      text: [
        '# Boats',
        'Glean chat, 2026-03-04',
        '## You',
        '> Question 1',
        '## Glean',
        '> Answer 1',
        'Sources:',
        '- [Plan](https://wiki.acme.example/plan)\n',
      ].join('\n\n'),
    },
  ])
})

it('follows a chat that went on, and gives one of the same title a file of its own', async () => {
  await importNow(chat('c1', 1), chat('c2', 1))
  const files = await importNow(chat('c1', 2), chat('c2', 1))
  expect(files.map(({ name }) => name)).toEqual(['Boats (1).md', 'Boats.md'])
  expect(files.filter(({ text }) => text.includes('Answer 2'))).toHaveLength(1)
})

it('keeps a chat when Glean lists none, and does not bring one Glean cut off', async () => {
  const whole = chat('c1', 2)
  await importNow(whole)
  expect(await importNow()).toHaveLength(1)
  expect((await itemsOf(person)).c1.goneAt).toBeNull()

  const cut = chat('c2', 2)
  expect(await importNow(whole, { ...cut, page: cut.page?.slice(0, 200) })).toHaveLength(1)
  expect((await itemsOf(person)).c2).toMatchObject({ status: 'failed', reason: 'unexpected_shape' })
})

it('tells of a chat that may miss its end until a whole one is saved', async () => {
  const late = { updated: '2026-03-04T09:30:00Z' }
  const [{ id, text }] = await importNow(chat('c1', 1, late), chat('c2', 1, { title: 'Whole' }))
  expect(text).toContain('Glean shows a later change to this chat.')
  expect(await unsure()).toEqual({ notes: [{ note: 'end_unsure', count: 1 }], listed: ['Boats'] })

  await importNow(chat('c1', 2), chat('c2', 1, { title: 'Whole' }))
  expect(await unsure()).toEqual({ notes: [], listed: [] })

  await importNow(chat('c1', 1, late))
  await deleteWorkspaceFile(workspaceId, id)
  expect(await unsure(), 'one the person deleted').toEqual({ notes: [], listed: [] })
})

it('tells of a chat Glean gives only in part, and never puts one in place of a whole one', async () => {
  const partOf = (id: string, turns: number) => {
    const whole = chat(id, turns)
    const { messages } = JSON.parse(whole.page ?? '')
    return { ...whole, page: chatPage(id, messages.slice(1)) }
  }
  const inPart = async () => {
    const page = { section: 'chat', filter: 'messages_missing', limit: 10 } as const
    return (await listItems(person, page)).data.map(({ retryable }) => ({ retryable }))
  }
  const [part] = await importNow(partOf('c1', 1))
  expect(part.text).toContain('This chat starts with an answer.')
  expect(await inPart()).toEqual([{ retryable: true }])
  const chats = async () => (await readReport(person)).sections.find((s) => s.section === 'chat')
  expect(await chats()).toMatchObject({
    retryable: 1,
    retryableLeftOut: 0,
    retryableInPart: 1,
  })

  // Glean gives it whole at the same date, which only a retry finds out.
  expect(await importNow(chat('c1', 1))).toEqual([part])
  const { run } = await startRun(person, 'retry')
  await workOnRun(run.id)
  const [retried] = await filesIn(workspaceId)
  expect(retried).toMatchObject({ id: part.id, text: expect.stringContaining('Question 1') })
  expect(await inPart()).toEqual([])

  const [whole] = await importNow(chat('c1', 2))
  expect(whole).toMatchObject({ id: part.id, text: expect.stringContaining('Question 2') })
  expect(await inPart()).toEqual([])

  expect(await importNow(partOf('c1', 3))).toEqual([whole])
  const [later] = await importNow(chat('c1', 4))
  expect(later.text).toContain('Answer 4')
})

it('still tells of it when a copy the person changed keeps a whole one from being saved', async () => {
  const [{ id }] = await importNow(chat('c1', 1))
  await edit(id, 'Mine')
  const [copy] = await importNow(chat('c1', 1, { updated: '2026-03-04T09:30:00Z' }))
  await edit(copy.id, 'Mine too')
  await importNow(chat('c1', 2, { updated: '2026-03-04T09:31:00Z' }))
  expect(await unsure()).toEqual({ notes: [{ note: 'end_unsure', count: 1 }], listed: ['Boats'] })
  await importNow(chat('c1', 3))
  expect(await unsure()).toEqual({ notes: [{ note: 'end_unsure', count: 1 }], listed: ['Boats'] })
})

it('tells of the copy it is about, whatever became of the person’s own file', async () => {
  const late = { updated: '2026-03-04T09:30:00Z' }
  const [{ id }] = await importNow(chat('c1', 1))
  await edit(id, 'Mine')
  const [copy] = await importNow(chat('c1', 1, late))
  await deleteWorkspaceFile(workspaceId, id)
  expect((await unsure()).listed).toEqual(['Boats'])
  await deleteWorkspaceFile(workspaceId, copy.id)
  expect(await unsure()).toEqual({ notes: [], listed: [] })
})
