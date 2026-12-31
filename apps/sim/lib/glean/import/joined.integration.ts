/**
 * The whole import as Sim runs it: the registration, people's stored sign-ins, the connector, the
 * job and every writer, over real PostgreSQL, Redis and storage. Only Glean's server, the one that
 * keeps memories, and the switches are made up.
 */
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import type { OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js'
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  mcpServers,
  meeting,
  meetingNote,
  meetingSummary,
  sourceImportItem,
  subscription,
} from '@sim/db/schema'
import { uploadsSetupMock } from '@sim/testing/mocks/uploads-setup.mock'
import { generateId } from '@sim/utils/id'
import { eq, isNotNull } from 'drizzle-orm'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const TENANT = 'https://fixture-be.glean.com'

const switches = vi.hoisted((): Record<string, boolean> => ({}))
/** Where memories are kept, and whether this is the Sim that has them. */
const memories = vi.hoisted(() => {
  vi.stubEnv('COPILOT_API_KEY', 'fixture-key')
  return { isHosted: false, url: '' }
})
const tenant = vi.hoisted(() => ({
  request: (async () => new Response(null, { status: 500 })) as typeof fetch,
}))
vi.mock('@/lib/uploads/core/setup.server', () => uploadsSetupMock)
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  return {
    ...actual,
    isFeatureEnabled: async (...args: Parameters<typeof actual.isFeatureEnabled>) =>
      switches[args[0]] ?? actual.isFeatureEnabled(...args),
  }
})
vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  get isHosted() {
    return memories.isHosted
  },
}))
vi.mock('@/lib/mothership/server/agent-url', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mothership/server/agent-url')>()),
  getMothershipBaseURL: async () => memories.url,
}))
vi.mock('@/lib/core/security/input-validation.server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/security/input-validation.server')>()),
  createSsrfGuardedFetchWithDispatcher: () => ({
    fetch: (...args: Parameters<typeof fetch>) => tenant.request(...args),
    dispatcher: { destroy: async () => {} },
  }),
}))
vi.mock('@/lib/mcp/domain-check', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/domain-check')>()),
  // Any public address: what is sent to it goes through the fetch above.
  validateMcpServerSsrf: async () => '8.8.8.8',
}))

import { createManagedMcpConnector } from '@/lib/credential-groups/managed-mcp-service'
import { ensureWorkspaceAccountsGroup } from '@/lib/credential-groups/service'
import { encryptManagedMcpTokens } from '@/lib/credentials/managed-mcp'
import {
  chatPage,
  FakeGlean,
  shortcut,
  toolText,
} from '@/lib/glean/__integration__/fake-glean.test-helpers'
import type { GleanImportActor } from '@/lib/glean/import/conditions'
import {
  addPerson,
  filesIn,
  itemsOf,
  runRow,
  withGleanFixtures,
} from '@/lib/glean/import/fixtures.test-helpers'
import type { GleanImportRunTrigger } from '@/lib/glean/import/ledger'
import { workOnRun } from '@/lib/glean/import/run'
import { startRun } from '@/lib/glean/import/runs'
import { readSettings } from '@/lib/glean/import/settings'
import { gleanImportWiring } from '@/lib/glean/import/wiring'
import { addMember, HOUR_MS } from '@/lib/meetings/fixtures.test-helpers'

withGleanFixtures()

/** Who the sign-in belongs to in the made-up Glean. */
const NAME = 'Robin Vale'
const COLLEAGUE = 'kim@acme.example'

const { source } = gleanImportWiring

let glean: FakeGlean
let person: Awaited<ReturnType<typeof addPerson>>
let admin: string
let group: string
/** What Glean answers when asked for a new token. */
let renewal: () => Response

beforeEach(async () => {
  switches.meetings = true
  switches['sim-links'] = false
  memories.isHosted = false
  glean = new FakeGlean()
  await glean.start()
  renewal = () => {
    throw new Error('No token was to be renewed')
  }
  tenant.request = async (input, init) => {
    const { origin, pathname } = new URL(input instanceof Request ? input.url : input)
    if (origin !== TENANT) throw new Error(`Sim asked ${origin}, which is not the tenant`)
    if (pathname === '/oauth/token') return renewal()
    if (pathname.includes('oauth-protected-resource')) {
      return Response.json({
        resource: `${TENANT}/mcp/default`,
        authorization_servers: [`${TENANT}/oauth`],
      })
    }
    if (pathname.includes('/.well-known/')) {
      return Response.json({
        issuer: `${TENANT}/oauth`,
        authorization_endpoint: `${TENANT}/oauth/authorize`,
        token_endpoint: `${TENANT}/oauth/token`,
        response_types_supported: ['code'],
        token_endpoint_auth_methods_supported: ['client_secret_post'],
      })
    }
    return fetch(`${glean.origin}${pathname}`, init)
  }
  person = await addPerson()
  admin = await addMember(person.organizationId, 'owner')
  const scope = { kind: 'organization', organizationId: person.organizationId } as const
  group = (await ensureWorkspaceAccountsGroup(scope, admin)).id
})
afterEach(() => glean.stop())

async function register() {
  await createManagedMcpConnector({
    organizationId: person.organizationId,
    credentialGroupId: group,
    userId: admin,
    input: {
      connectorId: 'glean',
      url: `${TENANT}/mcp/default`,
      oauthClientId: 'fixture-client',
      oauthClientSecret: 'fixture-client-secret',
    },
  })
}

/** Stores the sign-in as connecting an account leaves it. */
async function signIn(
  userId: string,
  { expiresInMs = HOUR_MS, ...tokens }: Partial<OAuthTokens> & { expiresInMs?: number } = {}
) {
  const [server] = await db
    .select()
    .from(mcpServers)
    .where(eq(mcpServers.organizationId, person.organizationId))
  const enrollmentId = generateId()
  await db.insert(credentialGroupEnrollment).values({
    id: enrollmentId,
    credentialGroupId: group,
    userId,
    email: `${userId}@example.test`,
    status: 'completed',
    invitationExpiresAt: new Date(Date.now() + HOUR_MS),
    invitedAt: new Date(),
  })
  await db.insert(credential).values({
    id: `mcp-cg-${generateId()}`,
    organizationId: person.organizationId,
    type: 'managed_mcp',
    displayName: 'Glean',
    grantedAt: new Date(),
    mcpTools: [],
    credentialGroupEnrollmentId: enrollmentId,
    mcpServerId: server.id,
    mcpOauthConfigVersion: server.oauthConfigVersion,
    managedOauthStatus: 'active',
    accessTokenExpiresAt: new Date(Date.now() + expiresInMs),
    encryptedOauthTokenSet: await encryptManagedMcpTokens({
      access_token: glean.token,
      refresh_token: 'fixture-refresh',
      token_type: 'Bearer',
      scope: 'mcp',
      issuer: `${TENANT}/oauth`,
      ...tokens,
    }),
  })
}

async function runFor(actor: GleanImportActor, trigger: GleanImportRunTrigger = 'manual') {
  const { run } = await startRun(actor, trigger)
  await workOnRun(run.id)
  return runRow(run.id)
}

const meetings = () =>
  db
    .select({ title: meeting.title, gist: meetingSummary.gist, notes: meetingNote.content })
    .from(meeting)
    .leftJoin(meetingSummary, eq(meetingSummary.meetingId, meeting.id))
    .leftJoin(meetingNote, eq(meetingNote.meetingId, meeting.id))
    .where(eq(meeting.ownerUserId, person.userId))

const files = async () =>
  (await filesIn(person.workspaceId)).map(({ name, text }) => ({ name, text }))

const artifactId = (digit: string) => digit.repeat(32)
const at = (time: string) => ({ created: time, updated: time })
const START = '2026-03-04T10:00:00Z'
const END = '2026-03-04T11:00:00Z'
const PLAN = {
  id: artifactId('d'),
  title: 'Boat plan',
  type: 'paper',
  owner: NAME,
  ...at(START),
  text: 'Paint it blue.',
}
const PAGE = '<html><body><p>Boats</p></body></html>'

describe('the joined import', () => {
  it('brings meetings and documents, follows them, and doubles none', async () => {
    const [summary, notes, plan, theirs, page] = ['a', 'b', 'd', 'e', 'f'].map(artifactId)
    const scribe = { title: 'Harbour review', type: 'scribe', owner: NAME }
    const paper = { type: 'paper', ...at('2026-03-05T10:00:00Z') }
    glean.artifacts = [
      {
        id: summary,
        ...scribe,
        ...at(END),
        text: 'We chose the blue boat.\n\n### Meeting Flow\n\n* Boats were compared.',
      },
      { id: notes, ...scribe, ...at(START), text: 'bring rope' },
      { id: plan, title: 'Boat plan', owner: NAME, ...paper, text: 'Paint it blue.' },
      { id: theirs, title: 'Tide table', owner: 'Kim Sato', ...paper, text: 'High at noon.' },
      { id: page, title: 'Boat page', owner: NAME, ...paper, type: 'html_code', text: PAGE },
    ]
    glean.transcripts = [
      {
        id: 'recording',
        title: 'Harbour review',
        created: START,
        updated: END,
        text: 'Spoken words.',
        attachments: [`ARTIFACTS_scribe_${summary}`, `ARTIFACTS_scribe_${notes}`],
      },
    ]
    await register()
    await signIn(person.userId)

    expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
    const brought = await meetings()
    expect(brought).toEqual([
      {
        title: 'Harbour review',
        gist: 'We chose the blue boat.',
        notes: expect.stringContaining('bring rope'),
      },
    ])
    expect(await files()).toEqual([
      { name: 'Boat page.html', text: PAGE },
      { name: 'Boat plan.md', text: expect.stringContaining('Paint it blue.') },
    ])

    const reads = glean.callsTo('get_artifact_version').length
    expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
    expect(glean.callsTo('get_artifact_version')).toHaveLength(reads)

    Object.assign(glean.artifacts[2], { updated: '2026-03-06T10:00:00Z', text: 'Paint it red.' })
    expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
    expect(await files()).toEqual([
      { name: 'Boat page.html', text: PAGE },
      { name: 'Boat plan.md', text: expect.stringContaining('Paint it red.') },
    ])
    expect(await meetings()).toEqual(brought)
  })

  it("brings the person's own agents as files, and only with a sign-in that may read them", async () => {
    const agent = (agent_id: string, created_by: { id: string; name: string }) => ({
      agent_id,
      name: `Agent ${agent_id}`,
      created_by,
      created_at: START,
      updated_at: START,
      instructions: `Instructions of ${agent_id}.`,
    })
    glean.artifacts = [PLAN]
    glean.people.set(PLAN.id, { author: 'person-me', owner: 'person-me' })
    glean.agents = [
      agent('mine', { id: 'person-me', name: NAME }),
      agent('theirs', { id: 'person-kim', name: 'Kim Sato' }),
    ]
    await register()
    await signIn(person.userId)
    expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
    expect((await files()).map(({ name }) => name)).toEqual(['Boat plan.md'])

    await db
      .delete(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.userId, person.userId))
    await signIn(person.userId, { scope: 'mcp documents agents' })
    expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
    expect(await files()).toEqual(
      expect.arrayContaining([
        { name: 'Boat plan.md', text: expect.any(String) },
        { name: 'Agent mine.md', text: expect.stringContaining('Instructions of mine.') },
      ])
    )
    expect(await files()).toHaveLength(2)
  })

  it('brings chats and projects as files, and keeps one that only the listing lacks', async () => {
    const message = (role: string, content: string) => ({
      role,
      content,
      ts: '2026-03-04 10:00:00 +0000 UTC',
    })
    const messages = [message('user', 'Which boat?'), message('assistant', 'The blue one.')]
    const chat = { id: 'c1', title: 'Boats', updated: START, page: chatPage('c1', messages) }
    const other = { id: 'c2', title: 'Sails', updated: START, page: chatPage('c2', messages) }
    glean.chats = [chat, other]
    glean.collections = [
      {
        id: 1,
        name: 'Harbour',
        creator: { metadata: { email: 'robin@acme.example' } },
        itemCount: 1,
        items: [{ itemType: 'URL', name: 'Tides', url: 'https://tides.example/today' }],
      },
      { id: 2, name: 'Not mine', creator: { metadata: { email: COLLEAGUE } } },
    ]
    await register()
    await signIn(person.userId, { scope: 'mcp collections' })
    expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
    expect(await filesIn(person.workspaceId)).toMatchObject([
      { folder: 'Chats', name: 'Boats.md', text: expect.stringContaining('> The blue one.') },
      {
        folder: 'Projects',
        name: 'Harbour.md',
        text: expect.stringContaining('[Tides](https://tides.example/today)'),
      },
      { folder: 'Chats', name: 'Sails.md' },
    ])

    // One that can still be read is not gone, whatever the listing lacked.
    glean.chats = [
      { ...other, unlisted: true },
      { id: 'c3', title: 'Oars', updated: START, page: chatPage('c3', messages) },
    ]
    glean.collections = glean.collections.slice(1)
    expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
    const items = await itemsOf(person)
    expect(items.c2).toMatchObject({ goneAt: null })
    expect(await files()).toHaveLength(4)
  })

  it('brings project files, and follows what Glean remembers only where Sim keeps memories', async () => {
    const entry = (id: string, category: string, source: string, content: string) => ({
      id,
      category,
      source,
      content,
      createdAt: START,
      updatedAt: START,
    })
    glean.memories = [
      entry('asked', 'UserDefinedMemories', 'GleanAssistant', 'Answer in short sentences.'),
      entry('learned', 'Preferences', 'GleanAssistant', 'Likes boats.'),
      {
        ...entry('project', 'NativeMemories', 'ClaudeCode', 'Use two spaces.'),
        metadata: { 'payload.project_name': 'harbour' },
      },
    ]
    const asked: string[] = []
    const keeper = createServer(async (request, response) => {
      const chunks: Buffer[] = []
      for await (const chunk of request) chunks.push(chunk as Buffer)
      const { action, document } = JSON.parse(Buffer.concat(chunks).toString())
      asked.push(`${action} ${document?.content ?? ''}`.trim())
      response.writeHead(200, { 'content-type': 'application/json' })
      const isSave = action === 'save'
      response.end(
        JSON.stringify({ outcome: isSave ? 'saved' : 'removed', revision: isSave ? 1 : null })
      )
    })
    await new Promise<void>((resolve) => keeper.listen(0, '127.0.0.1', resolve))
    memories.url = `http://127.0.0.1:${(keeper.address() as AddressInfo).port}`
    try {
      await register()
      await signIn(person.userId)
      expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
      expect(await files()).toEqual([
        { name: 'harbour (Claude Code).md', text: expect.stringContaining('Use two spaces.') },
      ])
      expect(Object.values(await itemsOf(person)).map(({ kind }) => kind)).toEqual(['project_file'])

      memories.isHosted = true
      await db.insert(subscription).values({
        id: generateId(),
        plan: 'enterprise',
        referenceId: person.organizationId,
        status: 'active',
        metadata: {},
      })
      expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
      expect(asked).toEqual(['save Answer in short sentences.'])
      expect(Object.values(await itemsOf(person))).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ title: 'Likes boats.', selected: false, status: 'found' }),
        ])
      )
      expect(await files()).toHaveLength(1)

      // Missing once can be an old answer, so it takes two listings some time apart.
      glean.memories = glean.memories.filter(({ id }) => id !== 'asked')
      expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
      expect(asked).toHaveLength(1)
      await db
        .update(sourceImportItem)
        .set({ goneAt: new Date(Date.now() - HOUR_MS) })
        .where(isNotNull(sourceImportItem.goneAt))
      expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
      expect(asked.slice(1)).toEqual(['remove'])
      expect(await files()).toHaveLength(1)
    } finally {
      keeper.close()
      await db.delete(subscription).where(eq(subscription.referenceId, person.organizationId))
    }
  })

  it('asks for no meetings where they are turned off for the organization', async () => {
    switches.meetings = false
    glean.artifacts = [
      { id: artifactId('b'), title: 'Notes', type: 'scribe', owner: NAME, ...at(START), text: 'x' },
    ]
    await register()
    await signIn(person.userId)
    expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
    expect(await itemsOf(person)).toEqual({})
  })

  it('brings an admin the links they hid in their own import, and the listed ones in the other', async () => {
    switches['sim-links'] = true
    glean.overrides.set('memory_schema', () =>
      toolText(`authenticated_user: "(Name: ${NAME}) (Email: ${COLLEAGUE})"`)
    )
    glean.shortcuts = [
      shortcut(1, 'open', COLLEAGUE),
      shortcut(2, 'hush', COLLEAGUE, { unlisted: true }),
    ]
    await register()
    await signIn(admin, { scope: 'mcp shortcuts' })
    const own = { organizationId: person.organizationId, userId: admin }
    const organization = { ...own, scope: 'organization' } as const
    const titles = async (actor: GleanImportActor) =>
      Object.values(await itemsOf(actor)).map(({ title }) => title)

    expect(await runFor(organization, 'preview')).toMatchObject({ status: 'completed' })
    expect(await titles(organization)).toEqual(['go/open'])
    expect(await runFor(own)).toMatchObject({ status: 'completed', error: null })
    expect(await titles(own)).toEqual(['go/hush'])
    expect(await titles(organization)).toEqual(['go/open'])
  })

  it("lists nothing of an admin's own for the organization", async () => {
    glean.artifacts = [PLAN]
    await register()
    await signIn(admin)
    const organization = {
      organizationId: person.organizationId,
      userId: admin,
      scope: 'organization',
    } as const
    expect(await runFor(organization, 'preview')).toMatchObject({ status: 'completed' })
    expect(await itemsOf(organization)).toEqual({})
    expect(glean.callsTo('search')).toEqual([])
  })
})

describe('the sign-in the import reads with', () => {
  it("is the person's own, from the registration to the run", async () => {
    const { organizationId } = person
    expect(await source.isRegistered(organizationId)).toBe(false)
    expect(await source.connection(person)).toBe('not_registered')

    await register()
    await signIn(admin)
    expect(await source.isRegistered(organizationId)).toBe(true)
    expect(await source.connection({ organizationId, userId: admin })).toBe('connected')
    expect(await source.connection(person)).toBe('not_signed_in')
    expect(await runFor(person)).toMatchObject({ status: 'failed', error: 'not_signed_in' })
    expect(glean.requests).toEqual([])

    await db
      .update(credentialGroup)
      .set({ status: 'disabled' })
      .where(eq(credentialGroup.id, group))
    expect(await source.isRegistered(organizationId)).toBe(false)
    expect(await source.connection({ organizationId, userId: admin })).toBe('not_registered')
  })

  it.each([
    {
      name: 'has run out and cannot be renewed',
      tokens: { refresh_token: undefined, expiresInMs: -HOUR_MS },
    },
    {
      name: 'is refused by Glean, which then will not renew it',
      tokens: { access_token: 'revoked' },
      renewed: () => Response.json({ error: 'invalid_grant' }, { status: 400 }),
    },
    { name: 'lacks the permission everything needs', tokens: { scope: 'search' } },
  ])('has to be made again when it $name', async ({ tokens, renewed }) => {
    if (renewed) renewal = renewed
    await register()
    await signIn(person.userId, tokens)
    expect(await runFor(person)).toMatchObject({ status: 'failed', error: 'needs_reauth' })
  })

  it.each([
    { name: 'the old one no longer works', accepted: 'token-of-another-account' },
    { name: 'the old one still works', accepted: 'token-1' },
  ])('is never swapped for another account’s during a run when $name', async ({ accepted }) => {
    glean.artifacts = [PLAN]
    await register()
    await signIn(person.userId)
    const send = tenant.request
    tenant.request = async (input, init) => {
      if (!String(init?.body).includes('get_artifact_version')) return send(input, init)
      tenant.request = send
      glean.token = accepted
      glean.overrides.set('memory_schema', () =>
        toolText(`authenticated_user: "(Name: Kim Sato) (Email: ${COLLEAGUE})"`)
      )
      await db
        .update(credential)
        .set({
          grantedAt: new Date(),
          encryptedOauthTokenSet: await encryptManagedMcpTokens({
            access_token: 'token-of-another-account',
            token_type: 'Bearer',
          }),
        })
        .where(eq(credential.organizationId, person.organizationId))
      return send(input, init)
    }

    const { id } = await runFor(person)
    expect(await runRow(id)).toMatchObject({ status: 'queued' })
    glean.token = 'token-of-another-account'
    await workOnRun(id)
    expect(await runRow(id)).toMatchObject({ status: 'failed', error: 'different_glean_person' })
    expect(await files()).toEqual([])
  })

  it('is renewed while the run goes on', async () => {
    glean.artifacts = [PLAN]
    renewal = () => Response.json({ access_token: glean.token, token_type: 'Bearer' })
    await register()
    await signIn(person.userId, { access_token: 'stale' })
    expect(await runFor(person)).toMatchObject({ status: 'completed', error: null })
    expect(await files()).toHaveLength(1)
  })

  it('is not waited on when the Glean server lacks a tool everything needs', async () => {
    glean.tools = glean.tools.filter((name) => name !== 'memory_schema')
    await register()
    await signIn(person.userId)
    expect(await runFor(person)).toMatchObject({ status: 'failed', error: 'missing_permission' })
  })

  it('turns the import off, and keeps the sign-in, when Glean refuses the registration', async () => {
    renewal = () => Response.json({ error: 'invalid_client' }, { status: 401 })
    await register()
    await signIn(person.userId, { expiresInMs: -HOUR_MS })
    await runFor(person)
    expect(await readSettings(person.organizationId)).toMatchObject({ enabled: false })
    expect(await source.connection(person)).toBe('connected')
  })
})
