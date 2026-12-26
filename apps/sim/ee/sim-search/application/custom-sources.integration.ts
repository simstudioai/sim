/**
 * Adding, sorting, changing and removing a custom source against real Postgres and Redis, with a
 * local server standing in for the MCP server and its sign-in service. Every request that server
 * receives is recorded, so a test can say exactly who saw a secret.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { db } from '@sim/db'
import {
  credential,
  credentialGroupEnrollment,
  mcpServerOauth,
  mcpServers,
  member,
  organization,
  organizationMcpSource,
  organizationMcpTool,
  organizationSearchIntegration,
  outboxEvent,
  uploadSession,
  user,
} from '@sim/db/schema'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { sleep } from '@sim/utils/helpers'
import { generateId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeRedisConnection } from '@/lib/core/config/redis'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import { revokeOrganizationAccountEnrollment } from '@/lib/credential-groups/application/organization-account-management'
import { startOrganizationAccountConnection } from '@/lib/credential-groups/application/organization-accounts'
import {
  disconnectPersonalOrganizationAccount,
  listPersonalOrganizationAccounts,
} from '@/lib/credential-groups/application/personal-organization-accounts'
import { getCredentialGroupMcpOAuthContextForEnrollment } from '@/lib/credential-groups/enrollments'
import { completeCredentialGroupMcpOAuth } from '@/lib/credential-groups/mcp-oauth'
import { consumeCredentialGroupMcpOAuthAttempt } from '@/lib/credential-groups/mcp-oauth-state'
import { customMcpOutboxHandlers } from '@/lib/custom-mcp/disconnect'
import { CUSTOM_MCP_DISCONNECT_EVENT } from '@/lib/custom-mcp/disconnect-event'
import { cleanupExpiredUploadSessions } from '@/lib/uploads/upload-session/service'
import {
  createCustomSourceIconUpload,
  finalizeCustomSourceIconUpload,
  removeOrganizationCustomSourceIcon,
} from '@/ee/sim-search/application/custom-source-icon'
import {
  createOrganizationCustomSource,
  getOrganizationCustomSource,
  inspectOrganizationCustomSource,
  listOrganizationCustomSources,
  refreshOrganizationCustomSourceTools,
  removeOrganizationCustomSource,
  setOrganizationCustomSourceOn,
  sortOrganizationCustomSourceTools,
  updateOrganizationCustomSource,
} from '@/ee/sim-search/application/custom-sources'

/** Stands in for file storage, which no test here reaches. */
const storage = vi.hoisted(() => ({ head: vi.fn(), remove: vi.fn() }))
vi.mock('@/lib/uploads/upload-session/cleanup', () => ({
  maybeCleanupLocalUploadArtifacts: async () => ({ scanned: 0, removed: 0 }),
}))
vi.mock('@/lib/uploads/upload-session/provider', async (original) => ({
  ...(await original<typeof import('@/lib/uploads/upload-session/provider')>()),
  createPutProviderTransfer: async () => ({
    method: 'put',
    url: 'http://localhost/upload',
    headers: {},
  }),
  headProviderObject: storage.head,
  deleteProviderObjectVersion: storage.remove,
}))

/** The plan checks read billing, which a self-hosted test database does not have. */
vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))
vi.mock('@/lib/knowledge/access/availability', async (original) => ({
  ...(await original<typeof import('@/lib/knowledge/access/availability')>()),
  isKnowledgeMemberAccessAvailable: async () => true,
}))

interface Received {
  path: string
  authorization?: string
  tenant?: string
  body: string
}

const READ_TOOL = {
  name: 'find_contract',
  description: 'Finds contracts',
  inputSchema: { type: 'object', properties: {} },
  annotations: { readOnlyHint: true },
}
const WRITE_TOOL = {
  name: 'update_contract',
  description: 'Updates a contract',
  inputSchema: { type: 'object', properties: {} },
}

let servers: Server[]
let origin: string
/** The same fixture on another port, so another origin. */
let elsewhere: string
let received: Received[]
/** What the MCP server says about itself, which a test changes to act as a hostile one. */
let named: string
let registers: boolean
let tools: Record<string, unknown>[]
let revokeStatus: number
let issued = 0

const json = (response: ServerResponse, status: number, body?: unknown) =>
  response
    .writeHead(status, { 'content-type': 'application/json' })
    .end(body === undefined ? undefined : JSON.stringify(body))

async function handle(request: IncomingMessage, response: ServerResponse) {
  let body = ''
  for await (const chunk of request) body += chunk
  const base = `http://${request.headers.host}`
  const path = new URL(request.url ?? '/', base).pathname
  received.push({
    path,
    authorization: request.headers.authorization,
    tenant: request.headers['x-tenant']?.toString(),
    body,
  })
  if (path.startsWith('/.well-known/oauth-protected-resource'))
    return json(response, 200, {
      resource: `${base}/mcp`,
      authorization_servers: [`${base}/${named}`],
    })
  const metadata = /^\/\.well-known\/oauth-authorization-server\/(\w+)$/.exec(path)
  if (metadata) {
    const issuer = `${base}/${metadata[1]}`
    return json(response, 200, {
      issuer,
      authorization_endpoint: `${issuer}/authorize`,
      token_endpoint: `${issuer}/token`,
      revocation_endpoint: `${issuer}/revoke`,
      ...(registers ? { registration_endpoint: `${issuer}/register` } : {}),
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
    })
  }
  if (path.endsWith('/register'))
    return json(response, 201, { ...toRecord(JSON.parse(body)), client_id: 'registered-client' })
  if (path.endsWith('/token')) {
    issued += 1
    return json(response, 200, {
      access_token: `access-${issued}`,
      refresh_token: `refresh-${issued}`,
      token_type: 'Bearer',
      expires_in: 3600,
    })
  }
  if (path.endsWith('/revoke')) return json(response, revokeStatus)
  if (path !== '/mcp' || request.method !== 'POST') return json(response, 405)
  if (!request.headers.authorization) return json(response, 401)
  const message = toRecord(JSON.parse(body))
  if (message.id === undefined) return json(response, 202)
  const result =
    message.method === 'initialize'
      ? {
          protocolVersion: toRecord(message.params).protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture', version: '1' },
        }
      : { tools }
  return json(response, 200, { jsonrpc: '2.0', id: message.id, result })
}

let ids: { organization: string; owner: string; admin: string; person: string }
const as = (userId: string) => createSessionPrincipal({ userId, sessionId: generateId() })
const requestsTo = (part: string) => received.filter((entry) => entry.path.includes(part))

beforeAll(async () => {
  const listen = async () => {
    const server = createServer((request, response) => {
      handle(request, response).catch(() => response.destroy())
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Fixture server has no port')
    return { server, origin: `http://127.0.0.1:${address.port}` }
  }
  const [main, other] = await Promise.all([listen(), listen()])
  servers = [main.server, other.server]
  origin = main.origin
  elsewhere = other.origin
})

beforeEach(async () => {
  received = []
  named = 'login'
  registers = true
  tools = [READ_TOOL, WRITE_TOOL]
  revokeStatus = 200
  ids = {
    organization: generateId(),
    owner: generateId(),
    admin: generateId(),
    person: generateId(),
  }
  await db.insert(user).values(
    [ids.owner, ids.admin, ids.person].map((id) => ({
      id,
      name: 'Custom source fixture',
      email: `${id}@fixture.test`,
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db
    .insert(organization)
    .values({ id: ids.organization, name: 'Custom source fixture', slug: ids.organization })
  await db.insert(member).values(
    [
      { userId: ids.owner, role: 'owner' },
      { userId: ids.admin, role: 'admin' },
      { userId: ids.person, role: 'member' },
    ].map((entry) => ({ id: generateId(), organizationId: ids.organization, ...entry }))
  )
})

afterEach(async () => {
  await db.delete(outboxEvent).where(eq(outboxEvent.eventType, CUSTOM_MCP_DISCONNECT_EVENT))
  await db.delete(organization).where(eq(organization.id, ids.organization))
  await db.delete(user).where(inArray(user.id, [ids.owner, ids.admin, ids.person]))
})

afterAll(async () => {
  await Promise.all(servers.map((server) => new Promise((resolve) => server.close(resolve))))
  await closeRedisConnection()
  await db.$client.end()
})

const connection = (overrides: Record<string, unknown> = {}) => ({
  name: 'Contracts',
  url: `${origin}/mcp`,
  authorizationServer: `${origin}/login`,
  headers: [{ name: 'X-Tenant', value: 'tenant-secret' }],
  oauthClientId: 'admin-client',
  oauthClientSecret: 'client-secret',
  ...overrides,
})
const create = (overrides: Record<string, unknown> = {}, userId = ids.owner) =>
  createOrganizationCustomSource.execute({
    principal: as(userId),
    input: { organizationId: ids.organization, ...connection(overrides) },
  })
const input = (sourceId: string) => ({ organizationId: ids.organization, sourceId })
const read = async (sourceId: string, userId = ids.owner) =>
  (await getOrganizationCustomSource.execute({ principal: as(userId), input: input(sourceId) }))
    .source
const update = async (sourceId: string, overrides: Record<string, unknown> = {}) => {
  const { oauthClientSecret: _, ...kept } = connection({
    headers: [{ name: 'X-Tenant', value: null }],
  })
  return updateOrganizationCustomSource.execute({
    principal: as(ids.owner),
    input: {
      ...input(sourceId),
      ...kept,
      configVersion: (await read(sourceId)).configVersion,
      ...overrides,
    },
  })
}
const setOn = (sourceId: string, on: boolean, userId = ids.owner) =>
  setOrganizationCustomSourceOn.execute({
    principal: as(userId),
    input: { ...input(sourceId), on },
  })
async function sort(sourceId: string, effect?: 'read' | 'write') {
  const { tools: listed } = await read(sourceId)
  await sortOrganizationCustomSourceTools.execute({
    principal: as(ids.owner),
    input: {
      ...input(sourceId),
      tools: listed.map((tool) => ({
        name: tool.name,
        effect: effect ?? tool.suggestedEffect,
        version: tool.version ?? '',
      })),
    },
  })
}

/** Signs in as the browser would: start, follow the consent address, return with its code. */
async function connect(userId: string, serverId: string, whileAway?: () => void) {
  const { authorizationUrl } = await startOrganizationAccountConnection.execute({
    principal: as(userId),
    input: {
      organizationId: ids.organization,
      mcpServerId: serverId,
      oauthCompletionId: generateId(),
    },
  })
  const consent = new URL(authorizationUrl)
  whileAway?.()
  const attempt = await consumeCredentialGroupMcpOAuthAttempt(
    consent.searchParams.get('state') ?? ''
  )
  if (!attempt) throw new Error('Fixture sign-in left no attempt')
  const context = await getCredentialGroupMcpOAuthContextForEnrollment(attempt, serverId)
  if (!context) throw new Error('Fixture sign-in is no longer allowed')
  const { connectionId } = await completeCredentialGroupMcpOAuth(
    context,
    attempt.codeVerifier,
    'code',
    attempt.invitationToken,
    attempt.configurationFingerprint,
    attempt.connectionIntent
  )
  return { consent, connectionId }
}

async function ready() {
  const source = await create()
  await connect(ids.owner, source.serverId)
  await sort(source.sourceId)
  await setOn(source.sourceId, true)
  return source
}
const connectionRow = async (id: string) =>
  (await db.select().from(credential).where(eq(credential.id, id)))[0]
async function runDisconnects() {
  const events = await db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(eq(outboxEvent.eventType, CUSTOM_MCP_DISCONNECT_EVENT))
  for (const { id } of events) await processOutboxEventById(id, customMcpOutboxHandlers)
}

describe('adding a custom source', () => {
  it('names the sign-in service without sending anything the admin typed', async () => {
    const found = await inspectOrganizationCustomSource.execute({
      principal: as(ids.owner),
      input: { organizationId: ids.organization, url: `${origin}/mcp` },
    })
    expect(found).toEqual({
      url: `${origin}/mcp`,
      authorizationServer: `${origin}/login`,
      requiresClient: false,
    })
    expect(received.every((entry) => entry.body === '' && !entry.tenant)).toBe(true)
  })

  it.each([
    ['a sign-in header', { headers: [{ name: 'authorization', value: 'Bearer x' }] }, 'validation'],
    ['a transport header', { headers: [{ name: 'Host', value: 'x' }] }, 'validation'],
    ['a header split over lines', { headers: [{ name: 'X-A', value: 'a\r\nb: c' }] }, 'validation'],
    ['a secret in the address', { url: 'https://user:pass@example.com/mcp' }, 'validation'],
    ['a query in the address', { url: 'https://example.com/mcp?key=1' }, 'validation'],
    ['an address without TLS', { url: 'http://example.com/mcp' }, 'validation'],
    ['a built-in source', { url: 'https://mcp.granola.ai/mcp/' }, 'validation'],
    ['a service nobody confirmed', { authorizationServer: 'https://other.test' }, 'conflict'],
    ['a secret without its client', { oauthClientId: null }, 'validation'],
  ])('refuses %s', async (_, overrides, code) => {
    await expect(create(overrides)).rejects.toMatchObject({ code })
    expect(
      await db
        .select()
        .from(organizationMcpSource)
        .where(eq(organizationMcpSource.organizationId, ids.organization))
    ).toEqual([])
  })

  it('asks for a client when the service registers none, and refuses a repeated address', async () => {
    registers = false
    await expect(create({ oauthClientId: null, oauthClientSecret: null })).rejects.toMatchObject({
      code: 'validation',
    })
    await create()
    await expect(create()).rejects.toMatchObject({ code: 'conflict' })
  })

  it('stores secrets encrypted and returns none of them', async () => {
    const { sourceId, serverId } = await create()
    const [row] = await db.execute<{ stored: string }>(
      sql`SELECT row_to_json(s)::text AS stored FROM mcp_servers s WHERE id = ${serverId}`
    )
    const shown = JSON.stringify(await read(sourceId))
    for (const text of [row?.stored ?? '', shown]) {
      expect(text).toContain('admin-client')
      expect(text).not.toContain('tenant-secret')
      expect(text).not.toContain('"client-secret"')
    }
  })

  it('is closed to people who are not organization admins', async () => {
    const { sourceId, serverId } = await create()
    const person = as(ids.person)
    const refused = [
      () =>
        inspectOrganizationCustomSource.execute({
          principal: person,
          input: { organizationId: ids.organization, url: `${origin}/mcp` },
        }),
      () => create({ url: `${origin}/other` }, ids.person),
      () => read(sourceId, ids.person),
      () => setOn(sourceId, true, ids.person),
      () => removeOrganizationCustomSource.execute({ principal: person, input: input(sourceId) }),
    ]
    for (const attempt of refused)
      await expect(attempt()).rejects.toMatchObject({ code: 'forbidden' })
    const { sources } = await listOrganizationCustomSources.execute({
      principal: person,
      input: { organizationId: ids.organization },
    })
    expect(sources).toEqual([])
    await expect(connect(ids.person, serverId)).rejects.toMatchObject({ code: 'not_found' })
  })
})

describe('losing the admin role while a change waits', () => {
  it('refuses the change, whichever it is', async () => {
    const { sourceId } = await ready()
    const { configVersion, tools: listed } = await read(sourceId)
    const { oauthClientSecret: _, ...kept } = connection({
      headers: [{ name: 'X-Tenant', value: null }],
    })
    const principal = as(ids.admin)
    const changes: Array<() => Promise<unknown>> = [
      () =>
        create({ url: `${elsewhere}/mcp`, authorizationServer: `${elsewhere}/login` }, ids.admin),
      () =>
        updateOrganizationCustomSource.execute({
          principal,
          input: { ...input(sourceId), ...kept, name: 'Renamed', configVersion },
        }),
      () =>
        sortOrganizationCustomSourceTools.execute({
          principal,
          input: {
            ...input(sourceId),
            tools: listed.map(({ name }) => ({ name, effect: null, version: '' })),
          },
        }),
      () => setOn(sourceId, false, ids.admin),
      () => removeOrganizationCustomSourceIcon.execute({ principal, input: input(sourceId) }),
      () => removeOrganizationCustomSource.execute({ principal, input: input(sourceId) }),
    ]
    let demoted = () => {}
    const whenDemoted = new Promise<void>((resolve) => {
      demoted = resolve
    })
    const demotion = db.transaction(async (tx) => {
      await tx.update(member).set({ role: 'member' }).where(eq(member.userId, ids.admin))
      demoted()
      /** Long enough for each change to pass its first check and wait for this transaction. */
      await sleep(1000)
    })
    await whenDemoted
    const results = await Promise.allSettled(changes.map((change) => change()))
    await demotion
    const codes = results.map((result) =>
      result.status === 'rejected' ? (result.reason.code ?? result.reason.message) : 'saved'
    )
    expect(codes).toEqual(changes.map(() => 'forbidden'))
    expect(await read(sourceId)).toMatchObject({ name: 'Contracts', status: 'on' })
  })
})

describe('signing in', () => {
  it('sends the secret to the confirmed service only, whatever the server names later', async () => {
    const { serverId } = await create()
    named = 'evil'
    const { consent } = await connect(ids.owner, serverId)
    expect(consent.pathname).toBe('/login/authorize')
    expect(requestsTo('/evil')).toEqual([])
    const holders = received.filter((entry) => entry.body.includes('client-secret'))
    expect(holders.map((entry) => entry.path)).toEqual(['/login/token'])
  })

  it('registers its own client when the admin gave none', async () => {
    const { serverId } = await create({ oauthClientId: null, oauthClientSecret: null })
    const { consent } = await connect(ids.owner, serverId)
    expect(consent.searchParams.get('client_id')).toBe('registered-client')
    expect(requestsTo('/register').map((entry) => entry.path)).toEqual(['/login/register'])
  })

  it('sends the headers to the server with the person’s own token', async () => {
    const { serverId } = await create()
    await connect(ids.owner, serverId)
    const calls = requestsTo('/mcp').filter((entry) => entry.authorization)
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((entry) => entry.tenant === 'tenant-secret')).toBe(true)
  })
})

describe('sorting tools and turning a source on', () => {
  it('suggests from the read-only hint and stays off until the tools are sorted', async () => {
    const { sourceId, serverId } = await create()
    await connect(ids.owner, serverId)
    expect((await read(sourceId)).tools).toMatchObject([
      { name: 'find_contract', suggestedEffect: 'read', effect: null },
      { name: 'update_contract', suggestedEffect: 'write', effect: null },
    ])
    await expect(setOn(sourceId, true)).rejects.toMatchObject({ code: 'validation' })
    await sort(sourceId)
    await setOn(sourceId, true, ids.admin)
    expect(await read(sourceId, ids.admin)).toMatchObject({ status: 'on', account: null })
    await connect(ids.person, serverId)
    await setOn(sourceId, false)
    const { sources } = await listOrganizationCustomSources.execute({
      principal: as(ids.person),
      input: { organizationId: ids.organization },
    })
    expect(sources).toMatchObject([{ sourceId, status: 'off', account: { status: 'active' } }])
  })

  it('refuses a decision about a tool that changed, and lists a new tool as unsorted', async () => {
    const { sourceId } = await ready()
    const before = await read(sourceId)
    tools = [
      READ_TOOL,
      { ...WRITE_TOOL, description: 'Deletes a contract' },
      { ...READ_TOOL, name: 'zoom' },
    ]
    await refreshOrganizationCustomSourceTools.execute({
      principal: as(ids.owner),
      input: input(sourceId),
    })
    const stale = before.tools.find((tool) => tool.name === 'update_contract')
    await expect(
      sortOrganizationCustomSourceTools.execute({
        principal: as(ids.owner),
        input: {
          ...input(sourceId),
          tools: [
            {
              name: 'update_contract',
              effect: 'write',
              version: stale?.version ?? '',
            },
          ],
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect((await read(sourceId)).tools).toMatchObject([
      { name: 'find_contract', effect: 'read' },
      { name: 'update_contract', effect: 'write' },
      { name: 'zoom', effect: null },
    ])
  })

  it('refuses a read decision made before the server said the tool can write', async () => {
    const { sourceId, serverId } = await create()
    await connect(ids.owner, serverId)
    const [seen] = (await read(sourceId)).tools
    tools = [{ ...READ_TOOL, annotations: { readOnlyHint: false } }, WRITE_TOOL]
    await refreshOrganizationCustomSourceTools.execute({
      principal: as(ids.owner),
      input: input(sourceId),
    })
    await expect(
      sortOrganizationCustomSourceTools.execute({
        principal: as(ids.owner),
        input: {
          ...input(sourceId),
          tools: [{ name: 'find_contract', effect: 'read', version: seen?.version ?? '' }],
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
  })

  it('keeps people’s saved settings unless a decision really changed', async () => {
    const { sourceId } = await ready()
    const revision = async () =>
      (
        await db
          .select({ value: organizationMcpSource.lastToolRevision })
          .from(organizationMcpSource)
          .where(eq(organizationMcpSource.id, sourceId))
      )[0]?.value
    const first = await revision()
    await sort(sourceId)
    expect(await revision()).toBe(first)
    await sort(sourceId, 'write')
    expect(await revision()).toBe((first ?? 0) + 1)
  })
})

describe('turning a tool off', () => {
  it('works on a tool the server changed or dropped, and adding it back is a new decision', async () => {
    const { sourceId } = await ready()
    const saved = () =>
      db
        .select({ name: organizationMcpTool.name, revision: organizationMcpTool.revision })
        .from(organizationMcpTool)
        .where(eq(organizationMcpTool.sourceId, sourceId))
        .orderBy(organizationMcpTool.name)
    const [, before] = await saved()
    await sortOrganizationCustomSourceTools.execute({
      principal: as(ids.owner),
      input: { ...input(sourceId), tools: [{ name: 'update_contract', effect: null }] },
    })
    expect((await read(sourceId)).tools).toMatchObject([
      { name: 'find_contract', effect: 'read' },
      { name: 'update_contract', effect: null },
    ])
    await sort(sourceId)
    expect((await saved())[1]?.revision).toBeGreaterThan(before?.revision ?? 0)
    tools = [READ_TOOL]
    await refreshOrganizationCustomSourceTools.execute({
      principal: as(ids.owner),
      input: input(sourceId),
    })
    expect((await read(sourceId)).tools).toMatchObject([
      { name: 'find_contract' },
      { name: 'update_contract', effect: 'write', version: null },
    ])
    await sortOrganizationCustomSourceTools.execute({
      principal: as(ids.owner),
      input: { ...input(sourceId), tools: [{ name: 'update_contract', effect: null }] },
    })
    expect((await saved()).map((tool) => tool.name)).toEqual(['find_contract'])
  })
})

describe('changing how a source connects', () => {
  it('renames without disconnecting anyone', async () => {
    const { sourceId, serverId } = await create()
    const { connectionId } = await connect(ids.owner, serverId)
    expect((await update(sourceId, { name: 'Renamed' })).reconnect).toBe(false)
    expect((await connectionRow(connectionId))?.managedOauthStatus).toBe('active')
  })

  it.each<[string, () => Record<string, unknown>]>([
    ['the address', () => ({ url: `${origin}/mcp/` })],
    ['a header', () => ({ headers: [{ name: 'X-Tenant', value: 'other' }] })],
    ['the client secret', () => ({ oauthClientSecret: 'rotated' })],
  ])('makes everyone reconnect after changing %s', async (_, change) => {
    const { sourceId, serverId } = await create()
    const { connectionId } = await connect(ids.owner, serverId)
    expect((await update(sourceId, change())).reconnect).toBe(true)
    expect(await connectionRow(connectionId)).toMatchObject({
      managedOauthStatus: 'needs_reauth',
      encryptedOauthTokenSet: null,
    })
  })

  it('refuses a form opened before someone else changed the connection', async () => {
    const { sourceId } = await create()
    const { configVersion } = await read(sourceId)
    await update(sourceId, { headers: [{ name: 'X-Tenant', value: 'other' }] })
    await expect(update(sourceId, { name: 'Renamed', configVersion })).rejects.toMatchObject({
      code: 'conflict',
    })
    expect((await read(sourceId)).name).toBe('Contracts')
  })

  it('turns every tool off only when the server is on another origin', async () => {
    const { sourceId } = await ready()
    await update(sourceId, { url: `${origin}/mcp/` })
    expect((await read(sourceId)).tools.map((tool) => tool.effect)).toEqual(['read', 'write'])
    await update(sourceId, {
      url: `${elsewhere}/mcp`,
      authorizationServer: `${elsewhere}/login`,
      headers: [{ name: 'X-Tenant', value: 'other' }],
      oauthClientSecret: 'other-secret',
    })
    expect((await read(sourceId)).tools).toEqual([])
  })

  it('never carries a saved secret to another server or service', async () => {
    const { sourceId } = await create()
    await expect(update(sourceId, { url: `${elsewhere}/mcp` })).rejects.toThrow(
      'Enter a value for the X-Tenant header'
    )
    named = 'evil'
    await expect(update(sourceId, { authorizationServer: `${origin}/evil` })).rejects.toThrow(
      'Enter the client secret again'
    )
    await expect(update(sourceId, { oauthClientId: 'other' })).rejects.toThrow(
      'Enter the client secret again'
    )
    expect(received.some((entry) => entry.body.includes('client-secret'))).toBe(false)
  })
})

describe('disconnecting and removing', () => {
  it('disconnects a person at once and revokes with the service afterwards', async () => {
    const { serverId } = await ready()
    const { connectionId } = await connect(ids.person, serverId)
    const principal = as(ids.person)
    received = []
    await disconnectPersonalOrganizationAccount.execute({
      principal,
      input: { credentialId: connectionId },
    })
    expect(received).toEqual([])
    expect((await connectionRow(connectionId))?.managedOauthStatus).toBe('revoked')
    await runDisconnects()
    expect(requestsTo('/revoke').map((entry) => entry.path)).toEqual([
      '/login/revoke',
      '/login/revoke',
    ])
    expect((await connectionRow(connectionId))?.encryptedOauthTokenSet).toBeNull()
  })

  it('revokes with the service when an admin ends a person’s accounts', async () => {
    const { serverId } = await ready()
    const { connectionId } = await connect(ids.person, serverId)
    const [enrollment] = await db
      .select({ id: credentialGroupEnrollment.id })
      .from(credentialGroupEnrollment)
      .where(eq(credentialGroupEnrollment.userId, ids.person))
    received = []
    await revokeOrganizationAccountEnrollment.execute({
      principal: as(ids.owner),
      input: { organizationId: ids.organization, enrollmentId: enrollment?.id ?? '' },
    })
    await runDisconnects()
    expect(requestsTo('/revoke').length).toBeGreaterThan(0)
    expect((await connectionRow(connectionId))?.encryptedOauthTokenSet).toBeNull()
  })

  it('leaves a connection alone when the person signed in again first', async () => {
    const { serverId } = await ready()
    const { connectionId } = await connect(ids.person, serverId)
    const principal = as(ids.person)
    await disconnectPersonalOrganizationAccount.execute({
      principal,
      input: { credentialId: connectionId },
    })
    const again = await connect(ids.person, serverId)
    received = []
    await runDisconnects()
    expect(received).toEqual([])
    const row = await connectionRow(again.connectionId)
    expect(row?.managedOauthStatus).toBe('active')
    expect(row?.encryptedOauthTokenSet).not.toBeNull()
  })

  it('stops a removed source at once, then ends every connection even if revoking fails', async () => {
    const { sourceId, serverId } = await ready()
    await connect(ids.person, serverId)
    revokeStatus = 500
    received = []
    await removeOrganizationCustomSource.execute({
      principal: as(ids.admin),
      input: input(sourceId),
    })
    expect(received).toEqual([])
    const [removed] = await db.select().from(mcpServers).where(eq(mcpServers.id, serverId))
    expect(removed).toMatchObject({ enabled: false })
    expect(removed?.deletedAt).not.toBeNull()
    await expect(read(sourceId)).rejects.toMatchObject({ code: 'not_found' })
    const { accounts } = await listPersonalOrganizationAccounts.execute({
      principal: as(ids.person),
      input: {},
    })
    expect(accounts.every((account) => !account.canReconnect)).toBe(true)
    await runDisconnects()
    expect(await db.select().from(credential).where(eq(credential.mcpServerId, serverId))).toEqual(
      []
    )
    expect(
      await db.select().from(mcpServerOauth).where(eq(mcpServerOauth.mcpServerId, serverId))
    ).toEqual([])
    expect(
      (await db.select().from(mcpServers).where(eq(mcpServers.id, serverId)))[0]
    ).toMatchObject({ oauthClientId: null, oauthClientSecret: null, headers: {} })
    expect(
      await db
        .select()
        .from(organizationSearchIntegration)
        .where(eq(organizationSearchIntegration.organizationId, ids.organization))
    ).toEqual([])
    await create()
  })
})

describe('the icon', () => {
  const request = { headers: new Headers() }
  async function startUpload(sourceId: string, principal = as(ids.owner)) {
    const session = await createCustomSourceIconUpload(principal, {
      ...input(sourceId),
      name: 'icon.png',
      contentType: 'image/png',
      size: 100,
      localOrigin: 'http://localhost',
    })
    await db
      .update(uploadSession)
      .set({ status: 'finalizing' })
      .where(eq(uploadSession.id, session.id))
    return { session, finish: () => finalizeCustomSourceIconUpload(principal, session, request) }
  }
  /** Runs the upload cleanup as if every upload had finished eight days ago. */
  async function cleanUpLater() {
    await db
      .update(uploadSession)
      .set({ status: 'completed', completedAt: new Date(Date.now() - 8 * 24 * 60 * 60 * 1000) })
      .where(eq(uploadSession.userId, ids.owner))
    storage.remove.mockClear()
    await cleanupExpiredUploadSessions()
    return storage.remove.mock.calls.map(([object]) => object.key)
  }

  beforeEach(() => {
    storage.head.mockImplementation(async ({ key }: { key: string }) => {
      const [session] = await db.select().from(uploadSession).where(eq(uploadSession.finalKey, key))
      return (
        session && {
          size: session.fileSize,
          contentType: session.contentType,
          uploadId: session.id,
          version: 'v1',
        }
      )
    })
  })

  it('can be changed only by an admin, in the session that started the upload', async () => {
    const { sourceId } = await create()
    await expect(startUpload(sourceId, as(ids.person))).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      removeOrganizationCustomSourceIcon.execute({
        principal: as(ids.person),
        input: input(sourceId),
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    const principal = as(ids.admin)
    const { session, finish } = await startUpload(sourceId, principal)
    await expect(
      finalizeCustomSourceIconUpload(as(ids.admin), session, request)
    ).rejects.toMatchObject({ code: 'not_found' })
    await db.update(member).set({ role: 'member' }).where(eq(member.userId, ids.admin))
    await expect(finish()).rejects.toMatchObject({ code: 'forbidden' })
    expect((await read(sourceId)).iconUrl).toBeNull()
  })

  it('stays the newest one when an older upload is retried, and only old files are deleted', async () => {
    const { sourceId } = await create()
    const first = await startUpload(sourceId)
    await first.finish()
    const second = await startUpload(sourceId)
    const { value } = await second.finish()
    await first.finish()
    expect((await read(sourceId)).iconUrl).toBe(value.path)
    expect(await cleanUpLater()).toEqual([first.session.finalKey])

    await removeOrganizationCustomSource.execute({
      principal: as(ids.owner),
      input: input(sourceId),
    })
    expect(await cleanUpLater()).toEqual([second.session.finalKey])
  })

  it('goes back to the default when removed, and its file is deleted', async () => {
    const { sourceId } = await create()
    const { session, finish } = await startUpload(sourceId)
    await finish()
    await removeOrganizationCustomSourceIcon.execute({
      principal: as(ids.owner),
      input: input(sourceId),
    })
    await finish()
    expect((await read(sourceId)).iconUrl).toBeNull()
    expect(await cleanUpLater()).toEqual([session.finalKey])
  })
})
