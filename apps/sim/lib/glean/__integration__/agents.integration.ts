/**
 * Agents read through a real session over HTTP, with real Redis, from a local server that answers
 * as Glean's agents API does. Everything in them is made up.
 */
import { generateId } from '@sim/utils/id'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

/** Requests are tried again as often as ever, without the waits between. */
vi.mock('@/lib/knowledge/documents/utils', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/knowledge/documents/utils')>()
  const retryWithExponentialBackoff: typeof actual.retryWithExponentialBackoff = (work, options) =>
    actual.retryWithExponentialBackoff(work, { ...options, initialDelayMs: 1, maxDelayMs: 5 })
  return { ...actual, retryWithExponentialBackoff }
})

import {
  FakeGlean,
  shortcut,
  toolFailure,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import { createGleanSession } from '@/lib/glean/session'
import type { GleanAgentItem, GleanDiscoverResult, GleanItemRef } from '@/lib/glean/types'

const ME = 'person-me'
const OTHER = 'person-other'
const SECRET = 'sk-made-up-credential'

let glean: FakeGlean
const open: { close(): Promise<void> }[] = []

beforeEach(async () => {
  glean = new FakeGlean()
  await glean.start()
  addNote('note-1')
})
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(open.splice(0).map((session) => session.close()))
  await glean.stop()
})

function addNote(
  id: string,
  people: { author?: string; owner?: string } = { author: ME, owner: ME },
  mine = true
) {
  glean.artifacts.push({
    id,
    title: id,
    type: 'paper',
    owner: 'Robin Vale',
    mine,
    created: '2026-01-01T08:00:00Z',
    updated: '2026-01-01T08:00:00Z',
    text: 'Words',
  })
  glean.people.set(id, people)
}

const agent = (id: string, creator: string | null = ME, values: Record<string, unknown> = {}) => ({
  agent_id: id,
  name: `Agent ${id}`,
  instructions: 'Answer kindly.',
  capabilities: { 'ap.io.messages': true },
  created_at: '2026-02-01T08:00:00Z',
  updated_at: '2026-02-02T08:00:00Z',
  ...(creator && { created_by: { id: creator, name: 'Robin Vale' } }),
  ...values,
})

function openSession() {
  const token = async () => ({
    accessToken: 'token-1',
    grantedScopes: ['mcp', 'shortcuts', 'documents', 'agents'],
    backendOrigin: glean.origin,
    mcpServerUrl: `${glean.origin}/mcp/default`,
  })
  const session = createGleanSession({
    tokens: { getToken: token, refreshToken: token },
    userId: generateId(),
    signal: new AbortController().signal,
    scope: 'person',
  })
  open.push(session)
  return session
}

const list = (session = openSession(), cursor?: string): Promise<GleanDiscoverResult> =>
  session.discover('agent', { cursor })

async function listOne(id: string): Promise<GleanItemRef> {
  const ref = (await list()).refs.find(({ externalId }) => externalId === id)
  if (!ref) throw new Error(`Agent ${id} was not listed`)
  return ref
}

async function readOne(ref: GleanItemRef): Promise<GleanAgentItem> {
  const result = await openSession().read(ref)
  if (result.status !== 'ok' || result.item.kind !== 'agent') throw new Error(result.status)
  return result.item
}

const owned = ({ refs }: GleanDiscoverResult) =>
  Object.fromEntries(refs.map(({ externalId, ownedByCaller }) => [externalId, ownedByCaller]))

describe('whose an agent is', () => {
  it('goes by its maker’s ID, though another person has the same name', async () => {
    glean.agents = [agent('mine'), agent('theirs', OTHER), agent('nobodys', null)]
    const page = await list()
    expect(owned(page)).toEqual({ mine: true, theirs: false, nobodys: false })
    expect(page.ownersUnknown).toBe(false)
    expect(page.refs[1].previewNotes).toEqual(['Created by Robin Vale'])
  })

  const unknown = async () => {
    glean.agents = [agent('mine'), agent('nobodys', null)]
    const page = await list()
    expect(owned(page)).toEqual({ mine: false, nobodys: false })
    expect(page.ownersUnknown).toBe(true)
  }
  const known = async () => expect(owned(await list())).toMatchObject({ mine: true })

  describe('from the person’s documents', () => {
    beforeEach(() => {
      glean.agents = [agent('mine')]
      glean.artifacts = []
    })

    it('does not count one that someone else began', async () => {
      addNote('begun-by-kim', { author: OTHER, owner: OTHER })
      glean.overrides.set('list_artifact_versions', () => ({
        content: [
          {
            type: 'text',
            text: 'artifactId: x\nversions[1]:\n  - createdBy:\n      email: kim@acme.example\n    version: 1',
          },
        ],
      }))
      await unknown()
      expect(glean.restCalls).not.toContain('POST /rest/api/v1/getdocuments')
    })

    it('does not count one whose author and owner differ, or that names neither', async () => {
      addNote('handed-over', { author: ME, owner: OTHER })
      addNote('bare', {})
      await unknown()
      addNote('whole')
      await known()
    })

    it('is unknown when they disagree, even with a go link that would tell', async () => {
      addNote('one')
      addNote('two', { author: OTHER, owner: OTHER })
      glean.shortcuts = [ownLink(ME)]
      await unknown()
    })
  })

  const ownLink = (id: string, email = 'robin@acme.example') =>
    shortcut(1, 'link', email, {
      createdBy: { obfuscatedId: id, metadata: { email } },
    })

  it('goes by the person’s own go links when no document tells', async () => {
    glean.agents = [agent('mine')]
    glean.artifacts = []
    glean.pageSize = 1
    glean.shortcuts = [ownLink(OTHER, 'kim@acme.example'), ownLink(ME, 'Robin@ACME.example')]
    await known()
    glean.restStatus = (path) => (path.endsWith('listshortcuts') ? 403 : undefined)
    glean.pageSize = 100
    await unknown()
  })

  it('gives up on the go links of a company that has very many', async () => {
    glean.agents = [agent('mine')]
    glean.artifacts = []
    glean.pageSize = 1
    glean.shortcuts = Array.from({ length: 101 }, (_, index) =>
      ownLink(index === 100 ? ME : OTHER, index === 100 ? undefined : 'kim@acme.example')
    )
    const { ownersUnknown } = await list()
    expect(ownersUnknown).toBe(true)
    expect(glean.restCalls.filter((call) => call.endsWith('listshortcuts'))).toHaveLength(100)
  })

  it('never takes an outage for an unknown owner', async () => {
    glean.agents = [agent('mine')]
    glean.overrides.set('list_artifact_versions', () => toolFailure('Something went wrong'))
    await expect(list()).rejects.toMatchObject({ category: 'provider_unavailable' })
    glean.overrides.clear()
    await known()
  })

  it('looks past a document that fails to the others and to go links', async () => {
    glean.agents = [agent('mine')]
    addNote('broken')
    glean.overrides.set('list_artifact_versions', ({ artifact_id }) =>
      artifact_id === 'broken' ? toolFailure('Something went wrong') : undefined
    )
    await known()
    glean.artifacts = glean.artifacts.filter(({ id }) => id === 'broken')
    glean.shortcuts = [ownLink(ME)]
    await known()
  })
})

describe('listing', () => {
  it('goes on from a cursor in another session, and calls nothing for each shared agent', async () => {
    glean.agents = Array.from({ length: 5 }, (_, index) => agent(`a${index}`, OTHER))
    glean.pageSize = 2
    const ids: string[] = []
    let cursor: string | undefined
    do {
      const page = await list(openSession(), cursor)
      expect(page.coverage).toBe('full')
      ids.push(...page.refs.map(({ externalId }) => externalId))
      cursor = page.nextCursor
    } while (cursor)
    expect(ids).toEqual(['a0', 'a1', 'a2', 'a3', 'a4'])
    expect(glean.restCalls.filter((call) => call.startsWith('GET'))).toEqual([])
  })

  it('calls nothing gone when an entry cannot be made out', async () => {
    glean.agents = [agent('mine'), agent('', OTHER), agent('..', OTHER)]
    const page = await list()
    expect(owned(page)).toEqual({ mine: true })
    expect(page.coverage).toBe('since')
  })

  it('stops on a cursor that leads back to itself', async () => {
    glean.agents = [agent('a'), agent('b')]
    glean.pageSize = 0
    await expect(list(openSession(), '0')).rejects.toThrow('next_cursor')
  })

  it.each([
    [403, 'missing_scope'],
    [404, 'toolset_disabled'],
  ])(
    'says that agents cannot be read when Glean answers %i, and not for an outage',
    async (status, reason) => {
      const readable = async () => (await openSession().probe()).readable.agent
      glean.restStatus = (path) => (path === '/api/agents/search' ? status : undefined)
      expect(await readable()).toEqual({ ok: false, reason, detail: expect.any(String) })
      glean.restStatus = () => 500
      expect(await readable()).toEqual({ ok: true })
    }
  )

  it('does not take an answer without a list for an empty one', async () => {
    glean.scripted = [
      (label) => (label === 'POST' ? { status: 200, body: '{"has_more":false}' } : undefined),
    ]
    await expect(list()).rejects.toMatchObject({ reason: 'unexpected_shape' })
  })

  it('goes on without what Glean rejects of one agent', async () => {
    glean.agents = [agent('mine'), agent('also-mine')]
    glean.restStatus = (path) => (path === '/api/agents/mine?state=DRAFT' ? 400 : undefined)
    const { refs } = await list()
    expect(refs).toHaveLength(2)
    expect(await readOne(refs[0])).toMatchObject({ draftRefused: true, draft: undefined })
    expect(await readOne(refs[1])).toMatchObject({ draftRefused: false })
  })

  it('reads its own agent whole though the listing says less of it and the draft is refused', async () => {
    glean.agents = [agent('mine')]
    glean.listed.set('mine', agent('mine', ME, { instructions: undefined, created_at: undefined }))
    glean.restStatus = (path) => (path.endsWith('state=DRAFT') ? 403 : undefined)
    expect((await readOne(await listOne('mine'))).current.instructions).toBe('Answer kindly.')
  })

  it.each([500, 408])('lists every agent when one keeps failing with %i', async (status) => {
    glean.agents = [agent('broken'), agent('mine')]
    glean.restStatus = (path) => (path.includes('broken/schemas') ? status : undefined)
    const page = await list()
    expect(owned(page)).toEqual({ broken: true, mine: true })
    await expect(openSession().read(page.refs[0])).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
    expect(await readOne(page.refs[1])).toMatchObject({ draftRefused: false })
  })

  it('fails when Glean fails on agent after agent', async () => {
    glean.agents = ['a', 'b', 'c', 'd'].map((id) => agent(id))
    glean.restStatus = (path) => (path.includes('/schemas') ? 500 : undefined)
    await expect(list()).rejects.toMatchObject({ category: 'provider_unavailable' })
  })

  it('reads an agent whose ID has to be written another way in an address', async () => {
    glean.agents = [agent('team/one?x=#1')]
    const ref = await listOne('team/one?x=#1')
    expect(ref.sourceUrl).toBe(`${glean.origin}/chat/agents/team%2Fone%3Fx%3D%231`)
    expect((await readOne(ref)).current.instructions).toBe('Answer kindly.')
  })
})

describe('the version of an agent that comes over', () => {
  it.each<[string, () => void]>([
    ['the draft', () => glean.drafts.set('mine', agent('mine', ME, { instructions: 'Be brief.' }))],
    ['the inputs', () => glean.schemas.set('mine', { input_schema: { Tone: { type: 'string' } } })],
    [
      'the tools',
      () => glean.schemas.set('mine', { tools: [{ tool_id: 't', display_name: 'Code Search' }] }),
    ],
  ])('changes with %s alone', async (_, change) => {
    glean.agents = [agent('mine')]
    const before = await listOne('mine')
    expect((await listOne('mine')).versionKey).toBe(before.versionKey)
    change()
    expect((await listOne('mine')).versionKey).not.toBe(before.versionKey)
  })

  it('is as whole for a shared agent the person ticked, and only for that one', async () => {
    glean.agents = [agent('picked', OTHER), agent('other', OTHER)]
    const versions = async () => {
      const ticked = async () => new Set(['picked'])
      const { refs } = await openSession().discover('agent', { ticked })
      return refs.map(({ versionKey }) => versionKey)
    }
    const before = await versions()
    expect(glean.restCalls.filter((call) => call.includes('/other'))).toEqual([])
    glean.drafts.set('picked', agent('picked', OTHER, { instructions: 'Be brief.' }))
    const after = await versions()
    expect(after.map((version, index) => version === before[index])).toEqual([false, true])
  })

  it('is not recorded for an agent read without what the listing had', async () => {
    glean.agents = [agent('mine')]
    const whole = await listOne('mine')
    glean.restStatus = (path) => (path.includes('/schemas') ? 403 : undefined)
    await expect(openSession().read(whole)).rejects.toMatchObject({
      category: 'provider_unavailable',
    })
    const item = await readOne(await listOne('mine'))
    expect(item.schemas).toBeUndefined()
  })
})

describe('reading', () => {
  it('gives a newer draft only where it differs', async () => {
    glean.agents = [agent('same'), agent('changed'), agent('unpublished', ME, { is_draft: true })]
    glean.drafts.set('same', agent('same', ME, { updated_at: '2026-03-01T08:00:00Z' }))
    glean.drafts.set('changed', agent('changed', ME, { instructions: 'Be brief.' }))
    expect((await readOne(await listOne('same'))).draft).toBeUndefined()
    expect((await readOne(await listOne('changed'))).draft?.instructions).toBe('Be brief.')
    const unpublished = await readOne(await listOne('unpublished'))
    expect(unpublished).toMatchObject({ neverPublished: true, draft: undefined })
  })

  it('reads the same inputs from the fields themselves and from a JSON Schema of them', async () => {
    glean.agents = [agent('mine')]
    const ref = await listOne('mine')
    const fields = { Tone: { type: 'string' }, type: { type: 'number' } }
    for (const input_schema of [
      fields,
      { type: 'object', properties: fields, required: ['Tone'] },
    ]) {
      glean.schemas.set('mine', { input_schema })
      const { schemas } = await readOne(ref)
      expect(schemas?.inputs).toMatchObject([
        { name: 'Tone', type: 'string' },
        { name: 'type', type: 'number' },
      ])
    }
  })

  it('calls an agent gone that Glean no longer has for the person', async () => {
    glean.agents = [agent('mine')]
    const ref = await listOne('mine')
    glean.agents = []
    expect(await openSession().read(ref)).toEqual({ status: 'gone' })
  })

  it('names a credential’s field and keeps nothing of what is in it', async () => {
    const credentials = [{ service_credential_id: SECRET }]
    glean.agents = [
      agent('mine', ME, {
        service_credentials: credentials,
        subagents: [{ name: 'Helper', service_credentials: credentials }],
        channels: { slack: { service_credential_id: SECRET, channel_mappings: [] } },
        tools: [{ tool_provider_id: 'native', customisation_data: { api_key: SECRET } }],
        instructions: { value: SECRET },
        metadata: { [SECRET]: SECRET },
        [`odd name ${SECRET}`]: 1,
      }),
    ]
    glean.schemas.set('mine', {
      token: SECRET,
      input_schema: { Tone: { type: 'string', default: SECRET } },
      tools: [{ display_name: 'Search', key: SECRET }],
    })
    const logged = vi.spyOn(process.stdout, 'write')
    const logs = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) =>
      vi.spyOn(console, level)
    )
    const ref = await listOne('mine')
    const item = await readOne(ref)
    const said = JSON.stringify([logged.mock.calls, ...logs.map(({ mock }) => mock.calls)])

    expect(JSON.stringify([ref, item])).not.toContain(SECRET)
    expect(said).not.toContain(SECRET)
    expect(item.current.instructions).toBeUndefined()
    expect(item.leftOut).toEqual([
      'a field with an unusual name',
      'channels.slack.service_credential_id',
      'instructions',
      'metadata',
      'service_credentials',
      'subagents.service_credentials',
      'tools.customisation_data.api_key',
    ])
  })
})
