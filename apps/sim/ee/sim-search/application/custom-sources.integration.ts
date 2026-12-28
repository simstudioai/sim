/**
 * Adding, sorting, changing and removing a custom source against real Postgres and Redis, with a
 * local server standing in for the MCP server and its sign-in service. Every request that server
 * receives is recorded, so a test can say exactly who saw a secret.
 */
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { db } from '@sim/db'
import {
  apiKey,
  assistantToolPermission,
  copilotChats,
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
import { and, eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashApiKey } from '@/lib/api-key/crypto'
import type { CustomSearchSetup } from '@/lib/api/contracts/custom-search-setup'
import { dispatchInProcessV2Request } from '@/lib/api/server/routes/in-process-transport'
import { closeRedisConnection } from '@/lib/core/config/redis'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import { revokeOrganizationAccountEnrollment } from '@/lib/credential-groups/application/organization-account-management'
import { startOrganizationAccountConnection } from '@/lib/credential-groups/application/organization-accounts'
import {
  disconnectPersonalOrganizationAccount,
  listPersonalOrganizationAccounts,
  reconnectPersonalOrganizationAccount,
} from '@/lib/credential-groups/application/personal-organization-accounts'
import { completePublicCredentialGroupMcpOAuth } from '@/lib/credential-groups/application/public-enrollment'
import { getCredentialGroupMcpOAuthContextForEnrollment } from '@/lib/credential-groups/enrollments'
import { hashInvitationToken } from '@/lib/credential-groups/links'
import { completeCredentialGroupMcpOAuth } from '@/lib/credential-groups/mcp-oauth'
import { consumeCredentialGroupMcpOAuthAttempt } from '@/lib/credential-groups/mcp-oauth-state'
import { customMcpOutboxHandlers } from '@/lib/custom-mcp/disconnect'
import { CUSTOM_MCP_DISCONNECT_EVENT } from '@/lib/custom-mcp/disconnect-event'
import { openCustomMcpSearchSession } from '@/lib/custom-mcp/search-session'
import { readLiveDocument, searchLiveKnowledge } from '@/lib/knowledge/live/application'
import { cliRequestRequiresApproval } from '@/lib/mothership/agent-cli/approval'
import { runCli } from '@/lib/mothership/agent-cli/run-cli'
import { executeSimCli } from '@/lib/mothership/tools/handlers/sim-cli'
import { organizationRoutes } from '@/lib/navigation/paths'
import { cleanupExpiredUploadSessions } from '@/lib/uploads/upload-session/service'
import { connectPersonalSearchIntegration } from '@/ee/sim-search/application/connect-personal-search-integration'
import {
  createCustomSourceIconUpload,
  finalizeCustomSourceIconUpload,
  removeOrganizationCustomSourceIcon,
} from '@/ee/sim-search/application/custom-source-icon'
import {
  readCustomSourceSearch,
  removeCustomSourceSearch,
  saveCustomSourceSearch,
  tryCustomSourceSearch,
} from '@/ee/sim-search/application/custom-source-search'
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
import { listPersonalSearchIntegrations } from '@/ee/sim-search/application/personal-search-integrations'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'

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

const search = vi.hoisted(() => ({ available: true }))

/** The plan checks read billing, which a self-hosted test database does not have. */
vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))
vi.mock('@/lib/knowledge/access/availability', async (original) => ({
  ...(await original<typeof import('@/lib/knowledge/access/availability')>()),
  isKnowledgeMemberAccessAvailable: async () => true,
  requireOrganizationSearchAvailable: async () => {
    if (!search.available) throw new Error('Search is not enabled for this organization')
  },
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
/** Where the server keeps its resource metadata, when that is not the well-known address. */
let metadataPath: string | undefined
let tools: Record<string, unknown>[]
let revokeStatus: number
/** How the service says a client proves itself when revoking; it need not say. */
let revokeMethods: string[] | undefined
/** The service has ended every sign-in and renews none. */
let signedOut: boolean
/** How the server answers a tool call, which a test changes to act as a server that changed. */
let answer: (call: Record<string, unknown>) => Record<string, unknown>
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
  if (
    metadataPath ? path === metadataPath : path.startsWith('/.well-known/oauth-protected-resource')
  )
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
      ...(revokeMethods ? { revocation_endpoint_auth_methods_supported: revokeMethods } : {}),
      ...(registers ? { registration_endpoint: `${issuer}/register` } : {}),
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['client_secret_post', 'none'],
    })
  }
  if (path.startsWith('/.well-known/')) return json(response, 404)
  if (path.endsWith('/register'))
    return json(response, 201, { ...toRecord(JSON.parse(body)), client_id: 'registered-client' })
  if (path.endsWith('/token')) {
    if (signedOut) return json(response, 400, { error: 'invalid_grant' })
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
  if (!request.headers.authorization || signedOut) {
    if (metadataPath)
      response.setHeader('www-authenticate', `Bearer resource_metadata="${base}${metadataPath}"`)
    return json(response, 401)
  }
  const message = toRecord(JSON.parse(body))
  if (message.id === undefined) return json(response, 202)
  const result =
    message.method === 'initialize'
      ? {
          protocolVersion: toRecord(message.params).protocolVersion,
          capabilities: { tools: {} },
          serverInfo: { name: 'fixture', version: '1' },
        }
      : message.method === 'tools/call'
        ? answer(toRecord(message.params))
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
  search.available = true
  received = []
  named = 'login'
  registers = true
  metadataPath = undefined
  tools = [READ_TOOL, WRITE_TOOL]
  revokeStatus = 200
  revokeMethods = undefined
  signedOut = false
  answer = () => ({ content: [] })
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
    expect(received.every((entry) => !entry.authorization && !entry.tenant)).toBe(true)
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

  it('uses the metadata address the server names when it is not the well-known one', async () => {
    metadataPath = '/custom/resource'
    const found = await inspectOrganizationCustomSource.execute({
      principal: as(ids.owner),
      input: { organizationId: ids.organization, url: `${origin}/mcp` },
    })
    expect(found.authorizationServer).toBe(`${origin}/login`)
    const { serverId } = await create()
    const { consent } = await connect(ids.owner, serverId)
    expect(consent.searchParams.get('resource')).toBe(`${origin}/mcp`)
    const [exchange] = requestsTo('/login/token')
    expect(new URLSearchParams(exchange?.body).get('resource')).toBe(`${origin}/mcp`)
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

describe('connecting from a card in chat', () => {
  it('starts the source’s own sign-in and reports the account it connected', async () => {
    const { sourceId } = await ready()
    const key = `custom_mcp:${sourceId}`
    const oauthCompletionId = generateId()
    const { url } = await connectPersonalSearchIntegration.execute({
      principal: as(ids.person),
      input: {
        organizationId: ids.organization,
        target: { type: 'link', provider: key, connectorType: key, connectionMode: 'live' },
        oauthCompletionId,
      },
    })
    const attempt = await consumeCredentialGroupMcpOAuthAttempt(
      new URL(url).searchParams.get('state') ?? ''
    )
    if (!attempt) throw new Error('Fixture sign-in left no attempt')
    const { connectionId } = await completePublicCredentialGroupMcpOAuth.execute({
      principal: {
        kind: 'credential_group_enrollment',
        userId: ids.person,
        organizationId: ids.organization,
        credentialGroupId: attempt.credentialGroupId,
        enrollmentId: attempt.enrollmentId,
        email: attempt.email,
        invitationTokenHash: hashInvitationToken(attempt.invitationToken),
      },
      input: { attempt, code: 'code' },
    })
    expect(
      await listPersonalSearchIntegrations.execute({
        principal: as(ids.person),
        input: {
          organizationId: ids.organization,
          connectorType: key,
          completionId: oauthCompletionId,
        },
      })
    ).toMatchObject({
      completedCredentialId: connectionId,
      connections: [
        { name: 'Contracts', accounts: [{ credentialId: connectionId, status: 'connected' }] },
      ],
      available: [],
    })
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

  it('turns every tool off when the address names another server, on the same host too', async () => {
    const { sourceId } = await ready()
    await update(sourceId, { url: `${origin}/mcp/` })
    expect((await read(sourceId)).tools.map((tool) => tool.effect)).toEqual(['read', 'write'])
    await update(sourceId, { url: `${origin}/other` })
    expect((await read(sourceId)).tools).toEqual([])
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

  it.each([
    ['in the header by default', undefined, false],
    ['in the body when the service takes only that', ['client_secret_post'], true],
  ])('proves the client %s when revoking', async (_, methods, inBody) => {
    revokeMethods = methods
    const { serverId } = await ready()
    const { connectionId } = await connect(ids.person, serverId)
    await disconnectPersonalOrganizationAccount.execute({
      principal: as(ids.person),
      input: { credentialId: connectionId },
    })
    await runDisconnects()
    const sent = requestsTo('/revoke').map(({ body, authorization }) => {
      const form = new URLSearchParams(body)
      return {
        client: form.get('client_id'),
        secret: form.get('client_secret'),
        header: authorization && Buffer.from(authorization.slice(6), 'base64').toString(),
      }
    })
    const [secret, header] = inBody
      ? ['client-secret', undefined]
      : [null, 'admin-client:client-secret']
    expect(sent).toEqual(Array(2).fill({ client: inBody ? 'admin-client' : null, secret, header }))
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

describe('setting up Search', () => {
  const VENDORS = [
    { guid: 'v-1', name: 'Acme Robotics', link: 'https://app.example.com/vendors/v-1' },
    { guid: 'v-2', name: 'Acme Paper', link: 'https://app.example.com/vendors/v-2' },
    { guid: 'v-3', name: 'Globex', link: 'https://app.example.com/vendors/v-3' },
  ]
  const text = (inputs: string[], required: string[] = inputs) => ({
    type: 'object',
    properties: Object.fromEntries(inputs.map((name) => [name, { type: 'string' }])),
    required,
    additionalProperties: false,
  })
  const LIST = {
    name: 'list_vendors',
    description: 'Lists vendors',
    inputSchema: text(['name']),
    annotations: { readOnlyHint: true },
  }
  const GET = {
    name: 'get_vendor',
    description: 'Opens a vendor',
    inputSchema: text(['guid']),
    annotations: { readOnlyHint: true },
  }
  const SETUP: CustomSearchSetup = {
    linkHosts: ['example.com'],
    recordTypes: [
      {
        name: 'Vendors',
        searches: [{ tool: 'list_vendors', arguments: { name: '{query}' }, ranked: true }],
        results: { hits: 'vendors', title: 'name', url: 'link' },
        read: {
          tool: 'get_vendor',
          arguments: { guid: '{record.guid}' },
          title: 'name',
          url: 'link',
        },
      },
    ],
  }
  const withSearch = (change: Partial<CustomSearchSetup['recordTypes'][number]>) => ({
    ...SETUP,
    recordTypes: SETUP.recordTypes.map((type) => ({ ...type, ...change })),
  })
  const toolCalls = () =>
    requestsTo('/mcp').filter(
      ({ body }) => body && toRecord(JSON.parse(body)).method === 'tools/call'
    )

  beforeEach(() => {
    tools = [LIST, GET, WRITE_TOOL]
    answer = ({ name, arguments: sent }) => {
      const args = toRecord(sent)
      const found =
        name === 'list_vendors'
          ? {
              vendors: VENDORS.filter((vendor) =>
                vendor.name.toLowerCase().includes(String(args.name).toLowerCase())
              ),
            }
          : { ...VENDORS.find(({ guid }) => guid === args.guid), notes: 'Net 30 terms' }
      return { content: [{ type: 'text', text: JSON.stringify(found) }] }
    }
  })

  const state = (sourceId: string) =>
    readCustomSourceSearch.execute({ principal: as(ids.owner), input: input(sourceId) })
  const attempt = (sourceId: string, setup?: CustomSearchSetup, queries = ['acme']) =>
    tryCustomSourceSearch.execute({
      principal: as(ids.owner),
      input: { ...input(sourceId), setup, queries },
    })
  const save = (sourceId: string, setup = SETUP, expectedRevision = 0, queries = ['acme']) =>
    saveCustomSourceSearch.execute({
      principal: as(ids.owner),
      input: { ...input(sourceId), setup, queries, expectedRevision },
    })
  const find = (userId: string, query = 'acme') =>
    searchLiveKnowledge.execute({
      principal: as(userId),
      input: { organizationId: ids.organization, query, topK: 10 },
    })
  const open = (userId: string, documentId: string) =>
    readLiveDocument.execute({
      principal: as(userId),
      input: {
        organizationId: ids.organization,
        documentId,
        limit: 8,
        resultSecretRegistry: new ResolvedSecretTraceRegistry(),
      },
    })

  it('finds and opens records as each person once an admin saves a setup', async () => {
    const source = await ready()
    await connect(ids.person, source.serverId)
    const personToken = `Bearer access-${issued}`
    expect((await find(ids.person)).results).toEqual([])

    await expect(save(source.sourceId)).resolves.toMatchObject({ saved: true, revision: 1 })
    received = []
    const { results } = await find(ids.person)
    expect(results.map(({ documentName }) => documentName)).toEqual(['Acme Robotics', 'Acme Paper'])
    const [first] = results
    if (!first) throw new Error('Nothing found')
    const document = await open(ids.person, first.documentId)
    expect(JSON.stringify(document)).toContain('Net 30 terms')
    expect(new Set(toolCalls().map(({ authorization }) => authorization))).toEqual(
      new Set([personToken])
    )
    await expect(open(ids.owner, first.documentId)).rejects.toMatchObject({ code: 'not_found' })

    await setOn(source.sourceId, false)
    received = []
    expect((await find(ids.person)).results).toEqual([])
    await expect(open(ids.person, first.documentId)).rejects.toBeInstanceOf(Error)
    expect(toolCalls()).toEqual([])
  })

  it('takes links that let anyone in out of what people read', async () => {
    const source = await ready()
    await connect(ids.person, source.serverId)
    const signed = 'Expires=1&Signature=letmein'
    const notes = `Net 30 terms, https://example.com/e-signature?page=2, [call](https://cdn.example.com/a.mp3?${signed}) https://user:letmein@files.example.com/a.pdf, https://example.com/@team and [plain](https://example.com)[copy](https://cdn.example.com/O'Brien(1).pdf?${signed})`
    answer = ({ name }) => {
      const vendor = { ...VENDORS[0], notes }
      const found = name === 'list_vendors' ? { vendors: [vendor] } : vendor
      return { content: [{ type: 'text', text: JSON.stringify(found) }] }
    }
    await save(source.sourceId)
    const [first] = (await find(ids.person)).results
    if (!first) throw new Error('Nothing found')
    const text = JSON.stringify(await open(ids.person, first.documentId))
    expect(text).toContain('https://example.com/e-signature?page=2, [call]([private link removed])')
    expect(text).toContain('https://example.com/@team')
    expect(text).not.toContain('letmein')
  })

  it('keeps the working setup when the new one does not work or was read too early', async () => {
    const { sourceId } = await ready()
    await save(sourceId)
    const results = { hits: 'vendors', title: 'label', url: 'link' }
    const refused = await save(sourceId, withSearch({ results }), 1)
    expect(refused).toMatchObject({ saved: false, revision: 1 })
    expect(refused.trial.recordTypes[0]?.searches[0]?.message).toContain('title')
    await expect(save(sourceId, SETUP, 0)).rejects.toMatchObject({ code: 'conflict' })
    await expect(save(sourceId, SETUP, 1, ['no such vendor'])).resolves.toMatchObject({
      saved: false,
    })
    await expect(state(sourceId)).resolves.toMatchObject({
      state: 'working',
      revision: 1,
      setup: SETUP,
    })
  })

  it('refuses a write tool, an unknown input and a link to another site', async () => {
    const { sourceId } = await ready()
    received = []
    const search = { arguments: { name: '{query}' }, ranked: true }
    await expect(
      attempt(sourceId, withSearch({ searches: [{ ...search, tool: WRITE_TOOL.name }] }))
    ).rejects.toThrow('update_contract is not a read tool')
    await expect(
      attempt(
        sourceId,
        withSearch({
          searches: [{ ...search, tool: 'list_vendors', arguments: { q: '{query}' } }],
        })
      )
    ).rejects.toThrow('list_vendors has no input q')
    expect(toolCalls()).toEqual([])
    const elsewhereOnly = await attempt(sourceId, { ...SETUP, linkHosts: ['other.test'] })
    expect(elsewhereOnly.passes).toBe(false)
  })

  it('needs fixing once the server changes its results, and works again when it changes back', async () => {
    const { sourceId } = await ready()
    await save(sourceId)
    const before = answer
    answer = () => ({
      content: [
        {
          type: 'text',
          text: JSON.stringify({ vendors: [{ label: 'Acme' }, { label: 'Globex' }] }),
        },
      ],
    })
    expect((await find(ids.owner)).results).toEqual([])
    await expect(state(sourceId)).resolves.toMatchObject({
      state: 'broken',
      brokenReason: 'result_fields_missing',
    })
    answer = before
    await expect(attempt(sourceId)).resolves.toMatchObject({ passes: true })
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'working', brokenReason: null })
  })

  it('does not save a setup whose tool was turned off after it was tried', async () => {
    const { sourceId } = await ready()
    let locked = () => {}
    const whenLocked = new Promise<void>((resolve) => {
      locked = resolve
    })
    const turningOff = db.transaction(async (tx) => {
      await tx
        .select({ id: organizationMcpSource.id })
        .from(organizationMcpSource)
        .where(eq(organizationMcpSource.id, sourceId))
        .for('update')
      await tx
        .delete(organizationMcpTool)
        .where(
          and(
            eq(organizationMcpTool.sourceId, sourceId),
            eq(organizationMcpTool.name, 'get_vendor')
          )
        )
      locked()
      /** Long enough for the trial to pass on the old decisions and wait for this transaction. */
      await sleep(1000)
    })
    await whenLocked
    await expect(save(sourceId)).rejects.toThrow('A tool Search uses changed')
    await turningOff
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'none', revision: 0 })
  })

  it('needs fixing while a tool it calls is off or gone from the server', async () => {
    const { sourceId, serverId } = await ready()
    await connect(ids.person, serverId)
    await save(sourceId)
    const refresh = () =>
      refreshOrganizationCustomSourceTools.execute({
        principal: as(ids.owner),
        input: input(sourceId),
      })
    tools = [LIST, WRITE_TOOL]
    await refresh()
    const broken = { state: 'broken', brokenReason: 'tool_unavailable' }
    await expect(state(sourceId)).resolves.toMatchObject(broken)
    tools = [LIST, GET, WRITE_TOOL]
    await expect(attempt(sourceId)).resolves.toMatchObject({ passes: true })
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'working', brokenReason: null })
    tools = [LIST, { ...GET, annotations: { readOnlyHint: false } }, WRITE_TOOL]
    await refresh()
    await expect(state(sourceId)).resolves.toMatchObject(broken)
    await expect(attempt(sourceId, SETUP)).rejects.toThrow('get_vendor is not a read tool')
    tools = [LIST, GET, WRITE_TOOL]
    await refresh()
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'working', brokenReason: null })
    await sortOrganizationCustomSourceTools.execute({
      principal: as(ids.owner),
      input: { ...input(sourceId), tools: [{ name: 'get_vendor', effect: null }] },
    })
    await expect(state(sourceId)).resolves.toMatchObject(broken)
  })

  it('reports an error a server sends beside an empty list, instead of finding nothing', async () => {
    const { sourceId } = await ready()
    answer = () => ({
      content: [
        {
          type: 'text',
          text: '{"vendors":[],"error":"Quota used up, see https://example.com/quota?token=letmein"}',
        },
      ],
    })
    const { recordTypes } = await attempt(sourceId, SETUP)
    expect(recordTypes[0]?.searches[0]).toMatchObject({
      status: 'failed',
      message: expect.stringContaining('Quota used up, see [private link removed]'),
    })
  })

  it('does not blame the setup when the source fails or finds nothing', async () => {
    const { sourceId } = await ready()
    await save(sourceId)
    answer = () => ({ isError: true, content: [{ type: 'text', text: 'Try again later' }] })
    await find(ids.owner)
    answer = () => ({ content: [{ type: 'text', text: '{"vendors":[]}' }] })
    expect((await find(ids.owner)).results).toEqual([])
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'working' })
  })

  const answers = (...values: unknown[]) => {
    answer = () => ({
      content: values.map((value) => ({ type: 'text', text: JSON.stringify(value) })),
    })
  }

  it.each([
    ['leaves out an empty list and sends other lists', () => answers({ facets: [{ id: 'open' }] })],
    ['sends an empty list where a record was', () => answers([])],
    [
      'sends one record without its link',
      () => answers({ vendors: [{ name: 'Acme', link: null }] }),
    ],
    ['sends one record that leaves its link out', () => answers({ vendors: [{ name: 'Acme' }] })],
    ['sends nothing at all', () => answers()],
  ])('does not blame the setup when the server %s', async (_, change) => {
    const { sourceId } = await ready()
    await save(sourceId)
    change()
    expect((await find(ids.owner)).results).toEqual([])
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'working' })
  })

  it('does not blame the setup for words the tool cannot take, or a record it cannot open', async () => {
    const { sourceId } = await ready()
    await save(sourceId)
    const [first] = (await find(ids.owner)).results
    if (!first) throw new Error('Nothing found')
    answers({ error: 'Vendor not found' })
    await expect(open(ids.owner, first.documentId)).rejects.toBeInstanceOf(Error)
    const short = { ...text(['name']), properties: { name: { type: 'string', maxLength: 10 } } }
    tools = [{ ...LIST, inputSchema: short }, GET, WRITE_TOOL]
    received = []
    expect((await find(ids.owner, 'acme robotics and paper')).results).toEqual([])
    expect(toolCalls()).toEqual([])
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'working' })

    tools = [{ ...LIST, inputSchema: text(['title']) }, GET, WRITE_TOOL]
    await find(ids.owner)
    await expect(state(sourceId)).resolves.toMatchObject({
      state: 'broken',
      brokenReason: 'input_rejected',
    })
  })

  it('needs fixing when the results become another shape', async () => {
    const { sourceId } = await ready()
    await save(sourceId)
    answers({ vendors: { nodes: VENDORS } })
    await find(ids.owner)
    await expect(state(sourceId)).resolves.toMatchObject({ brokenReason: 'result_fields_missing' })
  })

  it('finds a lone record from a server that sends one text block per record', async () => {
    const { sourceId } = await ready()
    const before = answer
    const perRecord = (count: number) => {
      answer = (call) =>
        call.name === 'list_vendors'
          ? {
              content: VENDORS.slice(0, count).map((vendor) => ({
                type: 'text',
                text: JSON.stringify({ ...vendor, labels: [{ id: 'l-1' }] }),
              })),
            }
          : before(call)
    }
    perRecord(2)
    const results = { hits: '', title: 'name', url: 'link' }
    await expect(save(sourceId, withSearch({ results }))).resolves.toMatchObject({ saved: true })
    for (const count of [2, 1, 0]) {
      perRecord(count)
      expect((await find(ids.owner)).results).toHaveLength(count)
    }
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'working' })
  })

  it('saves only when every search answered and the opened record is the one found', async () => {
    const { sourceId } = await ready()
    const before = answer
    const [search] = SETUP.recordTypes[0]?.searches ?? []
    if (!search) throw new Error('No search')
    const twice = withSearch({
      searches: [search, { ...search, arguments: { name: 'limited {query}' } }],
    })
    answer = (call) =>
      String(toRecord(call.arguments).name).startsWith('limited')
        ? { isError: true, content: [{ type: 'text', text: 'Rate limit reached' }] }
        : before(call)
    const limited = await save(sourceId, twice)
    expect(limited.saved).toBe(false)
    expect(limited.trial.recordTypes[0]?.searches[1]?.status).toBe('unconfirmed')

    answer = (call) =>
      call.name === 'get_vendor'
        ? { content: [{ type: 'text', text: JSON.stringify({ name: 'Initech', notes: 'Other' }) }] }
        : before(call)
    const read = {
      tool: 'get_vendor',
      arguments: { guid: '{record.guid}' },
      title: '{record.name}',
      url: '{record.link}',
    }
    const wrong = await save(sourceId, withSearch({ read }))
    expect(wrong.trial.recordTypes[0]?.read.status).toBe('failed')
    expect(wrong.saved).toBe(false)
  })

  it('adds, turns on and connects nothing where Search is off, and still turns a source off', async () => {
    const { sourceId, serverId } = await ready()
    search.available = false
    const off = 'Search is not enabled'
    await expect(create()).rejects.toThrow(off)
    await expect(setOn(sourceId, true)).rejects.toThrow(off)
    await expect(connect(ids.person, serverId)).rejects.toThrow(off)
    const [account] = await db
      .select({ id: credential.id })
      .from(credential)
      .where(eq(credential.mcpServerId, serverId))
    if (!account) throw new Error('Not connected')
    await expect(
      reconnectPersonalOrganizationAccount.execute({
        principal: as(ids.owner),
        input: { credentialId: account.id, oauthCompletionId: generateId() },
      })
    ).rejects.toThrow(off)
    await setOn(sourceId, false)
    await expect(read(sourceId)).resolves.toMatchObject({ status: 'off' })
  })

  it('does not try a draft with a tool the admin set to ask first, and still searches with it', async () => {
    const { sourceId, serverId } = await ready()
    const [account] = await db
      .select({ id: credential.id })
      .from(credential)
      .where(eq(credential.mcpServerId, serverId))
    if (!account) throw new Error('Not connected')
    await db.insert(assistantToolPermission).values({
      organizationId: ids.organization,
      userId: ids.owner,
      credentialId: account.id,
      overrides: { [`custom_mcp:${sourceId}:list_vendors`]: { version: 1, policy: 'ask' } },
    })
    received = []
    const draft = await attempt(sourceId, SETUP)
    expect(draft.recordTypes[0]?.searches[0]?.message).toContain('ask first')
    expect(toolCalls()).toEqual([])
    await expect(save(sourceId)).resolves.toMatchObject({ saved: true })
  })

  it('leaves out a record it could not open or link to safely, and never blames the setup for one', async () => {
    const { sourceId } = await ready()
    await save(sourceId)
    const [acme, paper, globex] = VENDORS
    const before = answer
    answers({
      vendors: [
        acme,
        { ...paper, guid: '' },
        { ...globex, link: 'https://app.example.com/v#/open?access_token=abc' },
      ],
    })
    const { results } = await find(ids.owner)
    expect(results.map(({ documentName }) => documentName)).toEqual(['Acme Robotics'])
    answer = before
    const [first] = (await find(ids.owner)).results
    if (!first) throw new Error('Nothing found')
    answers({ name: 'Acme Robotics', notes: 'No link on this one' })
    await expect(open(ids.owner, first.documentId)).rejects.toBeInstanceOf(Error)
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'working' })
  })

  it('keeps the results when the next page’s cursor is too long to carry', async () => {
    tools = [{ ...LIST, inputSchema: text(['name', 'after'], ['name']) }, GET, WRITE_TOOL]
    const { sourceId } = await ready()
    const paged = withSearch({
      searches: [
        { tool: 'list_vendors', arguments: { name: '{query}', after: '{cursor}' }, ranked: true },
      ],
      results: { hits: 'vendors', title: 'name', url: 'link', nextCursor: 'next' },
    })
    await expect(save(sourceId, paged)).resolves.toMatchObject({ saved: true })
    answers({ vendors: VENDORS, next: 'c'.repeat(5000) })
    expect((await find(ids.owner)).results).toHaveLength(3)
  })

  it('asks for whole days that cover the end of a date range', async () => {
    tools = [{ ...LIST, inputSchema: text(['name', 'before'], ['name']) }, GET, WRITE_TOOL]
    const { sourceId } = await ready()
    const dated = withSearch({
      searches: [
        {
          tool: 'list_vendors',
          arguments: { name: '{query}', before: '{endDate:date}' },
          ranked: true,
        },
      ],
    })
    await expect(save(sourceId, dated)).resolves.toMatchObject({ saved: true })
    received = []
    await searchLiveKnowledge.execute({
      principal: as(ids.owner),
      input: {
        organizationId: ids.organization,
        query: 'acme',
        topK: 10,
        filters: { endDate: '2026-12-02T05:00:00.000Z' },
      },
    })
    expect(toolCalls().map(({ body }) => toRecord(JSON.parse(body ?? '')).params)).toEqual([
      expect.objectContaining({ arguments: { name: 'acme', before: '2026-12-03' } }),
    ])
  })

  it.each<[string, Partial<CustomSearchSetup['recordTypes'][number]>, unknown, unknown]>([
    [
      'moves a nested list',
      { results: { hits: 'data.items', title: 'name', url: 'link' } },
      { data: { items: VENDORS } },
      { data: { results: VENDORS } },
    ],
    [
      'renames the field that picks the kind',
      {
        results: {
          hits: 'vendors',
          title: 'name',
          url: 'link',
          keepOnly: { field: 'kind', equals: 'vendor' },
        },
      },
      { vendors: VENDORS.map((vendor) => ({ ...vendor, kind: 'vendor' })) },
      { vendors: VENDORS.map((vendor) => ({ ...vendor, type: 'vendor' })) },
    ],
  ])('needs fixing when the server %s', async (_, change, works, moved) => {
    const { sourceId } = await ready()
    const before = answer
    const list = (found: unknown) => {
      answer = (call) =>
        call.name === 'list_vendors'
          ? { content: [{ type: 'text', text: JSON.stringify(found) }] }
          : before(call)
    }
    list(works)
    await expect(save(sourceId, withSearch(change))).resolves.toMatchObject({ saved: true })
    list(moved)
    await find(ids.owner)
    await expect(state(sourceId)).resolves.toMatchObject({ brokenReason: 'result_fields_missing' })
  })

  it('says a search failed when the server puts its error in the answer', async () => {
    const { sourceId } = await ready()
    await save(sourceId)
    answers({ error: 'Quota used up' })
    const trial = await attempt(sourceId)
    expect(trial.recordTypes[0]?.searches[0]?.message).toContain('Quota used up')
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'working' })
  })

  it('asks the person to reconnect when the service has ended their sign-in', async () => {
    const { sourceId } = await ready()
    await save(sourceId)
    signedOut = true
    await expect(attempt(sourceId)).rejects.toThrow('Reconnect your account')
  })

  it('stops using a sign-in the person has replaced', async () => {
    const { sourceId, serverId } = await ready()
    await save(sourceId)
    const owned = eq(credential.mcpServerId, serverId)
    const [account] = await db.select({ id: credential.id }).from(credential).where(owned)
    if (!account) throw new Error('Not connected')
    const session = await openCustomMcpSearchSession({
      organizationId: ids.organization,
      userId: ids.owner,
      credentialId: account.id,
      surface: 'search',
      signal: AbortSignal.timeout(20_000),
    })
    try {
      await session.call('list_vendors', { name: 'acme' })
      await db
        .update(credential)
        .set({ grantedAt: new Date(Date.now() + 1000) })
        .where(owned)
      received = []
      await expect(session.call('list_vendors', { name: 'acme' })).rejects.toThrow(
        'connection changed'
      )
      expect(toolCalls()).toEqual([])
    } finally {
      await session.close()
    }
  })

  it('is closed to members, and stops when an admin removes it', async () => {
    const { sourceId } = await ready()
    await save(sourceId)
    const principal = as(ids.person)
    const owned = input(sourceId)
    for (const refused of [
      () => readCustomSourceSearch.execute({ principal, input: owned }),
      () => tryCustomSourceSearch.execute({ principal, input: { ...owned, queries: ['acme'] } }),
      () =>
        saveCustomSourceSearch.execute({
          principal,
          input: { ...owned, setup: SETUP, queries: ['acme'], expectedRevision: 1 },
        }),
      () =>
        removeCustomSourceSearch.execute({ principal, input: { ...owned, expectedRevision: 1 } }),
    ])
      await expect(refused()).rejects.toMatchObject({ code: 'forbidden' })
    await removeCustomSourceSearch.execute({
      principal: as(ids.owner),
      input: { ...owned, expectedRevision: 1 },
    })
    expect((await find(ids.owner)).results).toEqual([])
    await expect(state(sourceId)).resolves.toMatchObject({ state: 'none', revision: 2 })
  })

  describe('by API key, CLI and chat', () => {
    const KEY = `sk-sim-fixture-${generateId()}`
    const flags = (argv: string[], organizationId = ids.organization) => [
      '--output',
      'json',
      ...argv,
      '--organization',
      organizationId,
    ]
    const search = (...argv: string[]) => ['organizations', 'search', ...argv]
    const custom = (...argv: string[]) => search('custom-sources', ...argv)

    /** Runs the real command against the real routes, with a key of the given person. */
    async function cli(argv: string[], userId = ids.owner) {
      const key = `${KEY}-${userId}`
      await db
        .insert(apiKey)
        .values({
          id: generateId(),
          userId,
          name: 'fixture',
          key,
          keyHash: hashApiKey(key),
          type: 'personal',
        })
        .onConflictDoNothing()
      const transport: typeof fetch = async (request, init) => {
        const sent = new NextRequest(new Request(request, init))
        sent.headers.set('x-forwarded-for', '127.0.0.1')
        return (await dispatchInProcessV2Request(sent)) ?? new Response(null, { status: 404 })
      }
      return runCli(
        flags(argv),
        { endpoint: 'http://localhost:3000', apiKey: key, transport },
        null
      )
    }
    const done = async (argv: string[]) => {
      const { exitCode, stdout, stderr } = await cli(argv)
      expect(exitCode, stderr).toBe(0)
      return JSON.parse(stdout)
    }

    /** Runs a command as Mothership does in the owner's organization chat. */
    async function chat(
      argv: string[],
      {
        asks = true,
        organizationId = ids.organization,
        chatOwner = ids.owner,
        workspaceId,
        service,
      }: {
        asks?: boolean
        organizationId?: string
        chatOwner?: string
        workspaceId?: string
        service?: { kind: 'service'; name: string; input: Record<string, unknown> }
      } = {}
    ) {
      const chatId = generateId()
      await db.insert(copilotChats).values({
        id: chatId,
        userId: chatOwner,
        organizationId: ids.organization,
        type: 'mothership',
        config: { conversationMode: 'agent' },
      })
      return executeSimCli(
        {
          request: {
            invocation: service ?? { kind: 'cli', argv: flags(argv, organizationId) },
            ...(workspaceId ? { workspaceId } : {}),
          },
        },
        {
          userId: ids.owner,
          workflowId: '',
          organizationId: ids.organization,
          chatId,
          toolCallId: generateId(),
          copilotToolExecution: true,
          requestMode: 'agent',
          toolApprovalsEnabled: asks,
          secretActorUserId: ids.owner,
          resolvedSecretTraceRegistry: new ResolvedSecretTraceRegistry([]),
        }
      )
    }

    it('takes a source from its address to results people find', async () => {
      const found = await done(custom('inspect', '--url', `${origin}/mcp`))
      expect(found).toMatchObject({ authorizationServer: `${origin}/login`, requiresClient: false })
      const added = await done(
        custom(
          'create',
          '--name',
          'Contracts',
          '--url',
          found.url,
          '--authorization-server',
          found.authorizationServer,
          '--headers',
          JSON.stringify([{ name: 'X-Tenant', value: 'tenant-secret' }]),
          '--oauth-client-id',
          'admin-client',
          '--oauth-client-secret',
          'client-secret'
        )
      )
      expect(added.webUrl).toContain(`/settings/integrations/custom/${added.id}`)
      const unconnected = await cli(custom('tools', 'refresh', added.id))
      expect(unconnected.stderr).toContain('Connect your own account to this source first')

      const [row] = await db
        .select({ serverId: organizationMcpSource.mcpServerId })
        .from(organizationMcpSource)
        .where(eq(organizationMcpSource.id, added.id))
      await connect(ids.owner, row?.serverId ?? '')
      const detail = await done(custom('get', added.id))
      const marks = detail.tools.map(
        (tool: { name: string; version: string; suggestedEffect: string }) => ({
          name: tool.name,
          version: tool.version,
          effect: tool.suggestedEffect,
        })
      )
      await done(custom('tools', 'update', added.id, '--tools', JSON.stringify(marks), '--yes'))

      const listed = await done(custom('tools', 'list', added.id))
      expect(listed.tools.map(({ name }: { name: string }) => name).sort()).toEqual([
        'get_vendor',
        'list_vendors',
      ])
      const described = await done(custom('tools', 'list', added.id, '--tool', 'list_vendors'))
      expect(described.tools).toMatchObject([{ inputSchema: { required: ['name'] } }])
      const called = await done(
        custom(
          'tools',
          'call',
          added.id,
          '--tool',
          'list_vendors',
          '--arguments',
          '{"name":"acme"}'
        )
      )
      expect(JSON.parse(called.result).vendors).toHaveLength(2)

      const setup = ['--setup', JSON.stringify(SETUP), '--query', 'acme']
      const trial = await done(custom('setup', 'try', added.id, ...setup))
      expect(trial.passes).toBe(true)
      const before = await done(custom('setup', 'get', added.id))
      expect(before).toMatchObject({ state: 'none', revision: 0 })
      const saved = await done(
        custom('setup', 'save', added.id, ...setup, '--expected-revision', '0', '--yes')
      )
      expect(saved).toMatchObject({ saved: true, revision: 1 })
      await done(custom('enable', added.id, '--yes'))
      expect((await find(ids.owner)).results).toHaveLength(2)

      for (const argv of [custom('list'), custom('get', added.id)]) {
        const shown = JSON.stringify(await done(argv))
        expect(shown).toContain('"status":"on"')
        expect(shown).not.toMatch(/tenant-secret|client-secret/)
      }
    })

    it('changes only what it was given, and keeps the secrets', async () => {
      const { sourceId, serverId } = await ready()
      await save(sourceId)
      const current = await done(custom('get', sourceId))
      const version = ['--config-version', String(current.configVersion)]
      const renamed = await done(
        custom('update', sourceId, '--name', 'Suppliers', ...version, '--yes')
      )
      expect(renamed).toMatchObject({ reconnect: false })
      await expect(read(sourceId)).resolves.toMatchObject({
        name: 'Suppliers',
        url: `${origin}/mcp`,
        headerNames: ['X-Tenant'],
        oauthClientId: 'admin-client',
        hasOauthClientSecret: true,
      })
      received = []
      expect((await find(ids.owner)).results).toHaveLength(2)
      expect(toolCalls().every(({ tenant }) => tenant === 'tenant-secret')).toBe(true)

      await done(custom('update', sourceId, '--headers', '[]', ...version, '--yes'))
      received = []
      await connect(ids.admin, serverId)
      expect((await read(sourceId)).headerNames).toEqual([])
      expect(requestsTo('/mcp').some(({ tenant }) => tenant)).toBe(false)

      const { configVersion } = await read(sourceId)
      const cleared = ['--oauth-client-id', 'null', '--config-version', String(configVersion)]
      await done(custom('update', sourceId, ...cleared, '--yes'))
      await expect(read(sourceId)).resolves.toMatchObject({
        oauthClientId: null,
        hasOauthClientSecret: false,
      })
    })

    it('lists tools without saving them, and names one it cannot show', async () => {
      const { sourceId, serverId } = await ready()
      const saved = () =>
        db
          .select({ refreshedAt: credential.mcpToolsRefreshedAt })
          .from(credential)
          .where(eq(credential.mcpServerId, serverId))
      const before = await saved()
      await done(custom('tools', 'list', sourceId))
      expect(await saved()).toEqual(before)
      const missing = await cli(custom('tools', 'list', sourceId, '--tool', 'delete_vendor'))
      expect(missing.stderr).toContain('delete_vendor')
    })

    it('refuses a member’s key every admin command, and shows members only what is on', async () => {
      const { sourceId } = await create()
      const before = await read(sourceId)
      for (const argv of [
        custom('get', sourceId),
        custom('inspect', '--url', `${origin}/mcp`),
        custom('delete', sourceId, '--yes'),
        custom('enable', sourceId, '--yes'),
        custom('tools', 'list', sourceId),
        custom('tools', 'call', sourceId, '--tool', 'list_vendors'),
        custom('setup', 'get', sourceId),
        search('integrations', 'update', 'notion', '--enabled', 'true', '--yes'),
      ]) {
        const { exitCode, stderr } = await cli(argv, ids.person)
        expect(exitCode, argv.join(' ')).not.toBe(0)
        expect(stderr).toMatch(/admin|permission|forbidden|not allowed/i)
      }
      expect(await read(sourceId)).toEqual(before)
      expect(JSON.parse((await cli(custom('list'), ids.person)).stdout)).toEqual([])
    })

    it('sends a member to a page they can open to connect', async () => {
      const { sourceId } = await ready()
      const link = async (userId: string) => {
        const { stdout } = await cli(custom('list'), userId)
        return JSON.parse(stdout).map(({ webUrl }: { webUrl: string }) => new URL(webUrl).pathname)
      }
      await expect(link(ids.owner)).resolves.toEqual([
        organizationRoutes(ids.organization).customSource(sourceId),
      ])
      await expect(link(ids.person)).resolves.toEqual([
        organizationRoutes(ids.organization).integrations,
      ])
    })

    it('lets an organization chat read, and change only when it can ask', async () => {
      const { sourceId } = await ready()
      const setup = ['--setup', JSON.stringify(SETUP), '--query', 'acme']
      const revision = ['--expected-revision', '0', '--yes']
      for (const argv of [
        custom('get', sourceId),
        custom('tools', 'call', sourceId, '--tool', 'get_vendor', '--arguments', '{"guid":"v-1"}'),
        custom('setup', 'try', sourceId, ...setup),
        search('integrations', 'list'),
      ])
        await expect(chat(argv, { asks: false }), argv.join(' ')).resolves.toMatchObject({
          success: true,
        })

      const saving = custom('setup', 'save', sourceId, ...setup, ...revision)
      for (const argv of [
        saving,
        custom('disable', sourceId, '--yes'),
        custom('delete', sourceId, '--yes'),
        search('integrations', 'update', 'notion', '--enabled', 'true', '--yes'),
      ])
        await expect(chat(argv, { asks: false }), argv.join(' ')).resolves.toMatchObject({
          success: false,
          error: expect.stringContaining('a person must approve it'),
        })
      const older = {
        kind: 'service' as const,
        name: 'search_sources',
        input: { action: 'approve', connectorType: 'gitlab', approved: true },
      }
      expect(cliRequestRequiresApproval({ invocation: older })).toBe(true)
      await expect(chat([], { asks: false, service: older })).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining('a person must approve it'),
      })
      await expect(chat([], { service: older })).resolves.toMatchObject({ success: true })
      const prepare = ['--connector-type', 'notion', '--access-mode', 'members']
      await expect(chat(search('sources', 'prepare', ...prepare))).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining('workspace ID'),
      })
      const file = custom('setup', 'save', sourceId, '--setup', '@setup.json', '--query', 'acme')
      await expect(chat([...file, ...revision])).resolves.toMatchObject({
        success: false,
        error: expect.stringContaining('instead of passing a file'),
      })
      await expect(state(sourceId)).resolves.toMatchObject({ state: 'none' })
      await expect(read(sourceId)).resolves.toMatchObject({ status: 'on' })

      await expect(chat(saving)).resolves.toMatchObject({ success: true })
      expect((await find(ids.owner)).results).toHaveLength(2)
    })

    it('keeps a chat to its own organization and its own person', async () => {
      const { sourceId } = await create()
      const elsewhereId = generateId()
      await db
        .insert(organization)
        .values({ id: elsewhereId, name: 'Other fixture', slug: elsewhereId })
      try {
        await expect(chat(custom('list'), { organizationId: elsewhereId })).resolves.toMatchObject({
          success: false,
          error: expect.stringContaining('Organization not found'),
        })
        await expect(
          chat(custom('get', sourceId), { chatOwner: ids.admin })
        ).resolves.toMatchObject({
          success: false,
        })
        await expect(chat(custom('list'), { workspaceId: generateId() })).resolves.toMatchObject({
          success: false,
          error: expect.stringContaining('leave out --workspace'),
        })
        const secret = ['--oauth-client-secret', '--headers=[{"name":"X-Key","value":"k"}]']
        for (const flag of secret)
          await expect(
            chat(custom('update', sourceId, '--config-version', '1', flag, 'client-secret'))
          ).resolves.toMatchObject({
            success: false,
            error: expect.stringContaining('Integrations settings'),
          })
        const usage = await chat(custom('create', '--name', 'Contracts'))
        expect(usage).toMatchObject({ success: false })
        expect(usage.error).toContain('--url')
      } finally {
        await db.delete(organization).where(eq(organization.id, elsewhereId))
      }
    })

    it('lists and turns off a built-in integration', async () => {
      const enabled = async () => {
        const data = await done(search('integrations', 'list'))
        return data.find((entry: { connectorType: string }) => entry.connectorType === 'gitlab')
      }
      await expect(enabled()).resolves.toMatchObject({
        enabled: false,
        accessMode: 'service_account',
      })
      await done(search('integrations', 'update', 'gitlab', '--enabled', 'true', '--yes'))
      await expect(enabled()).resolves.toMatchObject({ enabled: true, serviceAccountReady: false })
      await done(search('integrations', 'update', 'gitlab', '--enabled', 'false', '--yes'))
      await expect(enabled()).resolves.toMatchObject({ enabled: false })
      const refused = await cli(
        search(
          'integrations',
          'update',
          'gitlab',
          '--enabled',
          'true',
          '--access-mode',
          'member',
          '--yes'
        )
      )
      expect(refused.exitCode).not.toBe(0)
      await expect(enabled()).resolves.toMatchObject({ enabled: false })
      const service = ['--enabled', 'false', '--access-mode', 'service_account', '--yes']
      const sourceless = await cli(search('integrations', 'update', 'google_drive', ...service))
      expect(sourceless.stderr).toContain('Pass --source-id')
    })
  })
})
