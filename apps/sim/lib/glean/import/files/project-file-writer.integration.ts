/**
 * Project files as files in the person's workspace, on real PostgreSQL and storage: word for word,
 * never over the person's own work, and never undone by an answer of Glean's that is out of date.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const storage = vi.hoisted(() => ({ root: '' }))
const wiring = vi.hoisted(() => ({ source: undefined as unknown, kinds: [] as unknown[] }))
vi.mock('@/lib/uploads/core/setup.server', () => ({
  get UPLOAD_DIR_SERVER() {
    return storage.root
  },
}))
vi.mock('@/lib/glean/import/wiring', () => ({ gleanImportWiring: wiring }))

import {
  FakeGlean as FakeGleanServer,
  type FakeMemory,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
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
import { createGleanSession } from '@/lib/glean/session'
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

/** Read over HTTP too, since a tool that saves a project again gets a new entry for it. */
describe('a project that its tool saved again', () => {
  let server: FakeGleanServer

  beforeEach(async () => {
    server = new FakeGleanServer()
    await server.start()
    const token = {
      accessToken: 'token-1',
      grantedScopes: ['mcp'],
      backendOrigin: server.origin,
      mcpServerUrl: `${server.origin}/mcp/default`,
    }
    wiring.source = {
      isRegistered: async () => true,
      connection: async () => 'connected',
      async open({ userId }: { userId: string }, signal: AbortSignal) {
        const tokens = { getToken: async () => token, refreshToken: async () => token }
        const { close, ...session } = createGleanSession({
          tokens,
          userId,
          signal,
          scope: 'person',
        })
        return { host: new URL(server.origin).host, close, session }
      },
    }
  })
  afterEach(() => server.stop())

  const saved = (
    id: string,
    content: string,
    minute: number,
    project: string | null = 'api',
    source = 'Codex'
  ): FakeMemory => ({
    id,
    category: 'NativeMemories',
    source,
    content,
    createdAt: at(minute).toISOString(),
    updatedAt: at(minute).toISOString(),
    ...(project !== null && {
      metadata: { 'payload.project_name': project, 'payload.source': source },
    }),
  })
  const importFrom = async (...memories: FakeMemory[]) => {
    server.memories = memories
    return importNow()
  }

  it('is the same file, and an older entry that is still listed changes nothing', async () => {
    expect(texts(await importFrom(saved('1', 'One', 1)))).toEqual([['api (Codex).md', 'One']])
    expect(texts(await importFrom(saved('2', 'Two', 2)))).toEqual([['api (Codex).md', 'Two']])
    const stale = saved('1', 'One', 1)
    expect(texts(await importFrom(stale))).toEqual([['api (Codex).md', 'Two']])
    for (const both of [
      [saved('3', 'Three', 3), stale],
      [stale, saved('3', 'Three', 3)],
    ]) {
      expect(texts(await importFrom(...both))).toEqual([['api (Codex).md', 'Three']])
    }
  })

  it('gets one copy beside a file the person edited, and stays deleted once they deleted it', async () => {
    const [{ id }] = await importFrom(saved('1', 'One', 1))
    await edit(id, 'Mine')
    const edited = [
      ['api (Codex) (from Glean).md', 'Three'],
      ['api (Codex).md', 'Mine'],
    ]
    await importFrom(saved('2', 'Two', 2))
    expect(texts(await importFrom(saved('3', 'Three', 3)))).toEqual(edited)
    expect(texts(await importFrom(saved('2', 'Two', 2)))).toEqual(edited)

    for (const { id } of await filesIn(workspaceId)) await deleteWorkspaceFile(workspaceId, id)
    expect(await importFrom(saved('4', 'Four', 4))).toEqual([])
  })

  it('goes by when an entry was made where Glean does not say when it changed', async () => {
    const undated = ({ updatedAt, ...memory }: FakeMemory): FakeMemory => memory
    const [older, newer] = [saved('1', 'One', 1), saved('2', 'Two', 2)].map(undated)
    expect(texts(await importFrom(newer, older))).toEqual([['api (Codex).md', 'Two']])
    expect(texts(await importFrom(older))).toEqual([['api (Codex).md', 'Two']])
  })

  it('keeps what is known of its age through an answer without any date', async () => {
    const { createdAt, updatedAt, ...dateless } = saved('3', 'Three', 3)
    await importFrom(saved('3', 'Three', 3))
    await importFrom(dateless)
    expect(texts(await importFrom(saved('2', 'Two', 2)))).toEqual([['api (Codex).md', 'Three']])
    await importFrom({ ...dateless, content: 'Of no known age' })
    expect(texts(await importFrom(dateless))).toEqual([['api (Codex).md', 'Three']])
  })

  it('does not come over in an older state when it was last saved empty', async () => {
    const other = saved('0', 'Other', 1, 'web')
    const emptied = [saved('2', ' \n', 2), saved('1', 'One', 1), other]
    expect(texts(await importFrom(...emptied))).toEqual([['web (Codex).md', 'Other']])
  })

  it('is the same one of two without any date, in whatever order they come', async () => {
    const [a, b] = [saved('1', 'One', 1), saved('2', 'Two', 2)].map(
      ({ createdAt, updatedAt, ...memory }): FakeMemory => memory
    )
    const first = texts(await importFrom(a, b))
    expect(first).toHaveLength(1)
    expect(texts(await importFrom(b, a))).toEqual(first)
  })

  it('is told from one of the same name elsewhere, or in another tool', async () => {
    const files = await importFrom(
      saved('1', 'Work', 1, '/work/api'),
      saved('2', 'Home', 1, '/home/api'),
      saved('3', 'Cursor', 1, '/work/api', 'Cursor'),
      saved('4', 'Nameless', 1, null),
      saved('5', 'Nameless too', 1, null)
    )
    expect(files.map(({ text }) => text).sort()).toEqual([
      'Cursor',
      'Home',
      'Nameless',
      'Nameless too',
      'Work',
    ])
    expect(
      files.filter(({ name }) => name.startsWith('api (Codex)')),
      'both keep the name of their project'
    ).toHaveLength(2)
  })
})
