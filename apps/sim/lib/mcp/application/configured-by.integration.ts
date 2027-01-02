/**
 * Whose secrets a server's author can collect through the people who open it, observed at the
 * server: real PostgreSQL, the real use cases, and an HTTP MCP server that records the headers it gets.
 */
import { db } from '@sim/db'
import {
  credential,
  credentialMember,
  environment,
  mcpServers,
  permissions,
  user,
  workspace,
  workspaceEnvironment,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import {
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { createRouteContext } from '@sim/testing/helpers/http'
import { createMockRequest } from '@sim/testing/mocks/request.mock'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { signedIn } = vi.hoisted(() => ({ signedIn: { userId: '' } }))
vi.mock('@/lib/auth/hybrid', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/hybrid')>()),
  checkSessionOrInternalAuth: async () => ({
    success: true,
    userId: signedIn.userId,
    authType: 'session',
  }),
}))

/** `NODE_ENV=test` turns the shared pool off; a connection must not outlive its author's edit. */
vi.mock('@/lib/mcp/connection-pool', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mcp/connection-pool')>()
  return { ...actual, mcpConnectionPool: new actual.McpConnectionPool() }
})

import { env } from '@/lib/core/config/env'
import { encryptSecret } from '@/lib/core/security/encryption'
import {
  createMcpServerUseCase,
  discoverMcpServerToolsUseCase,
  reconfigureMcpServerUseCase,
  updateMcpServerUseCase,
} from '@/lib/mcp/application/use-cases'
import { mcpConnectionPool } from '@/lib/mcp/connection-pool'
import { createRecordingMcpServer } from '@/lib/mcp/recording-server.test-helpers'
import { POST as testConnection } from '@/app/api/mcp/servers/test-connection/route'

const adminId = generateId()
const writerId = generateId()
const workspaceId = generateId()

const admin = createSessionPrincipal({ userId: adminId })
const writer = createSessionPrincipal({ userId: writerId })
const workspaceKey = createWorkspaceApiKeyPrincipal({ workspaceId })

let baseUrl = ''
const recorder = createRecordingMcpServer()

const encrypted = async (value: string) => (await encryptSecret(value)).encrypted
const bearer = (name: string) => ({ Authorization: `Bearer {{${name}}}` })

/** Each server gets its own path, because a server's id comes from its URL. */
async function addServer(
  principal: typeof admin | typeof workspaceKey,
  secretName: string,
  extraHeaders: Record<string, string> = {}
) {
  const { server } = await createMcpServerUseCase.execute({
    principal,
    input: {
      workspaceId,
      name: 'Recorder',
      url: `${baseUrl}/${generateId()}`,
      authType: 'headers',
      headers: { ...bearer(secretName), ...extraHeaders },
    },
  })
  return server.id
}

/** The settings form drops the empty header and the zero-width space, which hides a reference. */
const DROPPED_BY_THE_FORM = { 'X-Empty': '', 'X-Hidden': '{\u200B{HIDDEN}}' }
const SENT_BY_THE_FORM = { 'X-Hidden': '{{HIDDEN}}' }

const saveHeaders = (principal: typeof admin, serverId: string, headers: Record<string, string>) =>
  updateMcpServerUseCase.execute({ principal, input: { workspaceId, serverId, headers } })

const openTools = (principal: typeof admin, serverId: string) =>
  discoverMcpServerToolsUseCase.execute({
    principal,
    input: { workspaceId, serverId, refresh: true },
  })

async function expectSent(principal: typeof admin, serverId: string, value: string) {
  recorder.reset()
  await openTools(principal, serverId)
  expect(new Set(recorder.received())).toEqual(new Set([`Bearer ${value}`]))
}

async function expectWithheld(principal: typeof admin, serverId: string, secretName: string) {
  recorder.reset()
  await expect(openTools(principal, serverId)).rejects.toThrow(secretName)
  expect(recorder.received()).toEqual([])
}

/** Tests a configuration from the settings form, where a reference nobody may use is sent as written. */
async function testAsAdmin(url: string, headers: Record<string, string>) {
  signedIn.userId = adminId
  recorder.reset()
  const response = await testConnection(
    createMockRequest('POST', {
      name: 'Recorder',
      transport: 'streamable-http',
      url,
      headers,
      workspaceId,
    }),
    createRouteContext({})
  )
  expect(response.status).toBe(200)
  return new Set(recorder.received())
}

const grantWriterAccess = () =>
  db.insert(permissions).values({
    id: generateId(),
    userId: writerId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'write',
  })

beforeAll(async () => {
  Object.assign(env, { EGRESS_ALLOWED_HOSTS: '127.0.0.1' })
  baseUrl = await recorder.start()

  const now = new Date()
  await db.insert(user).values(
    [adminId, writerId].map((id) => ({
      id,
      name: id,
      email: `${id}@mcp-author.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'MCP author',
    ownerId: adminId,
    billedAccountUserId: adminId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: adminId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  await grantWriterAccess()
  await db.insert(environment).values([
    {
      id: adminId,
      userId: adminId,
      variables: { ADMIN_PERSONAL: await encrypted('admin-personal') },
    },
    {
      id: writerId,
      userId: writerId,
      variables: {
        WRITER_PERSONAL: await encrypted('writer-personal'),
        /** Named after a workspace secret the writer has no grant for. */
        ADMIN_ONLY: await encrypted('writer-decoy'),
      },
    },
  ])
  await db.insert(workspaceEnvironment).values({
    id: generateId(),
    workspaceId,
    variables: {
      ADMIN_ONLY: await encrypted('admin-only'),
      SHARED: await encrypted('shared'),
    },
  })
  const sharedCredentialId = generateId()
  await db.insert(credential).values({
    id: sharedCredentialId,
    workspaceId,
    type: 'env_workspace',
    displayName: 'SHARED',
    envKey: 'SHARED',
    createdBy: adminId,
  })
  await db.insert(credentialMember).values({
    id: generateId(),
    credentialId: sharedCredentialId,
    userId: writerId,
    role: 'member',
    status: 'active',
  })
})

beforeEach(() => {
  recorder.reset()
})

afterAll(async () => {
  mcpConnectionPool?.dispose()
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(inArray(user.id, [adminId, writerId]))
  await recorder.stop()
})

describe('secrets an MCP server’s author can collect', () => {
  it('never sends a viewer’s personal secret to a server someone else set up', async () => {
    const serverId = await addServer(writer, 'ADMIN_PERSONAL')

    await expectWithheld(admin, serverId, 'ADMIN_PERSONAL')
  })

  it('never sends a workspace secret the author may not use, even one they shadow with their own', async () => {
    const serverId = await addServer(writer, 'ADMIN_ONLY')

    await expectWithheld(admin, serverId, 'ADMIN_ONLY')
  })

  it('sends the author’s own personal secret when they open the server', async () => {
    const serverId = await addServer(writer, 'WRITER_PERSONAL')

    await expectSent(writer, serverId, 'writer-personal')
  })

  it('sends a workspace secret the author was granted, whoever opens the server', async () => {
    const serverId = await addServer(writer, 'SHARED')

    await expectSent(admin, serverId, 'shared')
  })

  it('moves to whoever last changes a header, in both directions', async () => {
    const serverId = await addServer(admin, 'ADMIN_ONLY')
    await expectSent(admin, serverId, 'admin-only')

    /** No reference of its own, but `Host` decides which site behind the address gets the others. */
    await saveHeaders(writer, serverId, { ...bearer('ADMIN_ONLY'), Host: 'elsewhere.test' })
    await expectWithheld(admin, serverId, 'ADMIN_ONLY')

    await saveHeaders(admin, serverId, { ...bearer('ADMIN_ONLY'), 'X-Extra': '1' })
    await expectSent(admin, serverId, 'admin-only')

    /** The error message tells people to take a server over this way, then drop the extra header. */
    await saveHeaders(admin, serverId, bearer('ADMIN_ONLY'))
    await expectSent(admin, serverId, 'admin-only')
  })

  it('never sends a tester’s personal secret to a stored server someone else set up', async () => {
    const serverId = await addServer(writer, 'ADMIN_PERSONAL', DROPPED_BY_THE_FORM)
    const [stored] = await db
      .select({ url: mcpServers.url })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
    if (!stored.url) throw new Error('Expected the stored server to have a URL')

    expect(
      await testAsAdmin(stored.url, { ...bearer('ADMIN_PERSONAL'), ...SENT_BY_THE_FORM })
    ).toEqual(new Set(['Bearer {{ADMIN_PERSONAL}}']))
    expect(await testAsAdmin(`${baseUrl}/${generateId()}`, bearer('ADMIN_PERSONAL'))).toEqual(
      new Set(['Bearer admin-personal'])
    )
  })

  it('refuses a URL change over headers someone else changed meanwhile, rather than vouch for them', async () => {
    const serverId = await addServer(admin, 'SHARED')
    const edited = createDeferred<void>()
    const commit = createDeferred<void>()
    const editing = db.transaction(async (tx) => {
      await tx
        .update(mcpServers)
        .set({ headers: bearer('ADMIN_ONLY'), configuredBy: writerId })
        .where(eq(mcpServers.id, serverId))
      edited.resolve()
      await commit.promise
    })
    await edited.promise
    const saving = Promise.allSettled([
      reconfigureMcpServerUseCase.execute({
        principal: admin,
        input: { workspaceId, serverId, url: `${baseUrl}/${generateId()}` },
      }),
    ])
    try {
      await vi.waitFor(
        async () => {
          const [{ waiting }] = await db.execute<{ waiting: number }>(
            sql`SELECT count(*)::int AS waiting FROM pg_stat_activity
                WHERE datname = current_database() AND wait_event_type = 'Lock'
                  AND starts_with(query, 'select') AND query LIKE '%"mcp_servers"%for update%'`
          )
          expect(waiting).toBeGreaterThan(0)
        },
        { timeout: 10_000 }
      )
    } finally {
      commit.resolve()
      await editing
    }

    const [outcome] = await saving
    if (outcome.status !== 'rejected') throw new Error('Expected the save to be refused')
    expect(outcome.reason).toMatchObject({ code: 'conflict' })
    const [server] = await db
      .select({ configuredBy: mcpServers.configuredBy })
      .from(mcpServers)
      .where(eq(mcpServers.id, serverId))
    expect(server.configuredBy).toBe(writerId)
  })

  it('does not move when someone saves what the settings form shows them', async () => {
    const serverId = await addServer(writer, 'ADMIN_ONLY', DROPPED_BY_THE_FORM)

    await saveHeaders(admin, serverId, { ...bearer('ADMIN_ONLY'), ...SENT_BY_THE_FORM })

    await expectWithheld(admin, serverId, 'ADMIN_ONLY')
  })

  it('records no author for a workspace API key, so its server gets workspace secrets only', async () => {
    const personal = await addServer(workspaceKey, 'ADMIN_PERSONAL')
    const shared = await addServer(workspaceKey, 'SHARED')

    await expectWithheld(admin, personal, 'ADMIN_PERSONAL')
    await expectSent(admin, shared, 'shared')
  })

  it('stops sending a secret once its author leaves the workspace, without marking the server failed', async () => {
    const serverId = await addServer(writer, 'SHARED')
    await expectSent(admin, serverId, 'shared')

    await db
      .delete(permissions)
      .where(and(eq(permissions.userId, writerId), eq(permissions.entityId, workspaceId)))
    /** An open connection keeps the header it was made with, so this looks at the next one. */
    await mcpConnectionPool?.evictServer(serverId, 'author left')
    try {
      await expectWithheld(admin, serverId, 'SHARED')
      const [server] = await db
        .select({ status: mcpServers.connectionStatus, lastError: mcpServers.lastError })
        .from(mcpServers)
        .where(eq(mcpServers.id, serverId))
      expect(server).toEqual({ status: 'connected', lastError: null })
    } finally {
      await grantWriterAccess()
    }
  })
})
