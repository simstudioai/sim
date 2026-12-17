/**
 * Agents all the way from Glean's answer to the files in a person's workspace: a local server that
 * answers as Glean does, a real session and import run, and real PostgreSQL, Redis and storage.
 * Everything in them is made up.
 */
import { db } from '@sim/db'
import { workspaceFiles } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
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
import { agentFileWriter } from '@/lib/glean/import/files/agent-writer'
import {
  addPerson,
  filesIn,
  runRow,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import { importWith } from '@/lib/glean/import/kinds'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import type { GleanImportSource } from '@/lib/glean/import/source'
import { createGleanSession } from '@/lib/glean/session'
import { updateWorkspaceFileContent } from '@/lib/uploads/contexts/workspace/file-manager'

withGleanFixtures(storage)

const ME = 'person-me'
/** What is easily lost or changed on the way: other alphabets, code, blank lines and spaces, length. */
const INSTRUCTIONS = [
  '# Rolle\n\nSvar på norsk. 日本語 👩‍🚀 “quoted” \\n is not a new line.',
  '```ts\nconst a = `b`\n```\n\n\n  indented, with spaces after  ',
  '<b>not HTML</b> | [[City]] | $& | {{x}}',
  ...Array.from({ length: 2_000 }, (_, index) => `Rule ${index + 1}: be kind to everyone.`),
  'The last line.',
].join('\n')

let glean: FakeGlean
let person: Awaited<ReturnType<typeof addPerson>>
let workspaceId: string

beforeEach(async () => {
  glean = new FakeGlean()
  await glean.start()
  glean.artifacts.push({
    id: 'note-1',
    title: 'A note',
    type: 'paper',
    owner: 'Robin Vale',
    created: '2026-01-01T08:00:00Z',
    updated: '2026-01-01T08:00:00Z',
    text: 'Words',
  })
  glean.people.set('note-1', { author: ME, owner: ME })
  person = await addPerson()
  if (!person.workspaceId) throw new Error('The person has no workspace')
  workspaceId = person.workspaceId
  wiring.kinds = [importWith(agentFileWriter)]
  wiring.source = {
    isRegistered: async () => true,
    connection: async () => 'connected',
    open: async ({ userId }, signal) => {
      if (!userId) throw new Error('Only a person imports agents')
      const token = async () => ({
        accessToken: glean.token,
        grantedScopes: ['mcp', 'shortcuts', 'documents', 'agents'],
        backendOrigin: glean.origin,
        mcpServerUrl: `${glean.origin}/mcp/default`,
      })
      const session = createGleanSession({
        tokens: { getToken: token, refreshToken: token },
        userId,
        signal,
        scope: 'person',
      })
      return { session, host: new URL(glean.origin).host, close: () => session.close() }
    },
  } satisfies GleanImportSource
})
afterEach(() => glean.stop())

const agent = (id: string, values: Record<string, unknown> = {}) => ({
  agent_id: id,
  name: `Agent ${id}`,
  created_by: { id: ME, name: 'Robin Vale' },
  created_at: '2026-02-01T08:00:00Z',
  updated_at: '2026-02-02T08:00:00Z',
  ...values,
})

/** Imports these and nothing else. A run that stopped early would leave files alone as well. */
async function importNow(...agents: Record<string, unknown>[]) {
  glean.agents = agents
  const { run } = await startRun(person, 'manual')
  expect(await workOnRun(run.id)).toEqual({ next: 'nothing' })
  expect(await runRow(run.id)).toMatchObject({ status: 'completed', error: null })
  const stored = await db
    .select({
      id: workspaceFiles.id,
      key: workspaceFiles.key,
      contentUpdatedAt: workspaceFiles.contentUpdatedAt,
    })
    .from(workspaceFiles)
    .where(eq(workspaceFiles.workspaceId, workspaceId))
  /** With where the bytes are and since when, which tell a file left alone from one rewritten alike. */
  return (await filesIn(workspaceId)).map((file) => ({
    ...file,
    stored: stored.find(({ id }) => id === file.id),
  }))
}

/** The text of a file's first block of copied text, which is the agent's instructions. */
const copied = (text: string) => /^(`{3,})text\n([\s\S]*?)\n\1$/m.exec(text)?.[2]

it('keeps every word, leaves the file alone until the agent changes, and then has all of the new one', async () => {
  const values = {
    description: 'Plans trips.',
    instructions: INSTRUCTIONS,
    model: { model_set_id: 'MODEL_X', mode: 'FAST' },
    tools: [{ tool_provider_id: 'native', selected_tools: [{ display_name: 'Code Search' }] }],
    trigger: {
      type: 'INPUT_FORM',
      input_fields: [{ display_name: 'City', type: 'TEXT' }],
      schedule: { frequency: '0 9 * * 1', timezone: 'Europe/Oslo' },
    },
  }
  const before = await importNow(agent('a', values))
  expect(before).toMatchObject([{ name: 'Agent a.md', folder: 'From Glean' }])
  expect(copied(before[0].text)).toBe(INSTRUCTIONS)
  for (const part of ['Plans trips.', 'MODEL_X', 'Code Search', '**City** (text)', '0 9 * * 1']) {
    expect(before[0].text).toContain(part)
  }

  expect(await importNow(agent('a', values)), 'imported again').toEqual(before)

  const instructions = `${INSTRUCTIONS}\nOne more.`
  const after = await importNow(agent('a', { ...values, instructions }))
  expect(after.map(({ id }) => id)).toEqual([before[0].id])
  expect(copied(after[0].text)).toBe(instructions)
})

it('keeps an edited file to the letter, with all of the newer agent beside it', async () => {
  const [file] = await importNow(agent('a', { instructions: 'Plan.' }))
  const mine = 'My own words 👋\n\n  as I left them\n'
  await updateWorkspaceFileContent(
    workspaceId,
    file.id,
    person.userId,
    Buffer.from(mine),
    undefined,
    { version: { source: 'user', authorUserId: person.userId }, syncLiveDoc: false }
  )
  const files = await importNow(agent('a', { instructions: INSTRUCTIONS }))
  expect(files).toHaveLength(2)
  expect(files.find(({ id }) => id === file.id)?.text).toBe(mine)
  expect(copied(files.find(({ id }) => id !== file.id)?.text ?? '')).toBe(INSTRUCTIONS)
  expect(await importNow(agent('a', { instructions: INSTRUCTIONS })), 'again').toEqual(files)
})

it('marks an agent Glean gave no instructions of, in its file', async () => {
  const files = await importNow(
    agent('part', { description: 'Plans trips.' }),
    agent('whole', { instructions: 'Plan.' })
  )
  const says = files.map(({ name, text }) => [name, text.includes("didn't give Sim this agent's")])
  expect(says).toEqual([
    ['Agent part.md', true],
    ['Agent whole.md', false],
  ])
  expect(files[0].text).toContain('Plans trips.')
})
