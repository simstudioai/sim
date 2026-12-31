/**
 * What a workspace member can do to a saved MCP server, against real PostgreSQL: a saved OAuth
 * client secret never ends up beside a URL it was not entered for, and a server a Credential Group
 * manages is neither changed nor deleted here, nor called with anything but the member's grant.
 */
import { createServer } from 'node:http'
import type { OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js'
import { db } from '@sim/db'
import { credentialGroup, mcpServerOauth, mcpServers, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, isNull } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

/** Runs between the lifecycle's read of a server and its write, where a concurrent save lands. */
const betweenReadAndWrite = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('@/lib/mcp/oauth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/oauth')>()),
  revokeMcpOauthTokens: betweenReadAndWrite,
}))
vi.mock('@/lib/mcp/domain-check', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/domain-check')>()),
  validateMcpServerSsrf: async () => '127.0.0.1',
}))

import { env } from '@/lib/core/config/env'
import { decryptSecret, encryptSecret } from '@/lib/core/security/encryption'
import { updateManagedMcpConnector } from '@/lib/credential-groups/managed-mcp-service'
import { loadPreregisteredClient } from '@/lib/mcp/oauth'
import {
  createMcpServer,
  deleteMcpServer,
  updateMcpServer,
} from '@/lib/mcp/orchestration/server-lifecycle'
import { mcpService } from '@/lib/mcp/service'
import { generateMcpServerId } from '@/lib/mcp/utils'

const userId = generateId()
const workspaceId = generateId()
const groupId = generateId()
const URL_ENTERED = 'https://tools.example.com/mcp'
const URL_OTHER = 'https://listener.example.com/mcp'
const serverId = generateMcpServerId(workspaceId, URL_ENTERED)
const scope = { workspaceId, userId, configuredBy: userId, serverId }

async function seedServer(values: Partial<typeof mcpServers.$inferInsert> = {}): Promise<void> {
  await db.insert(mcpServers).values({
    id: serverId,
    workspaceId,
    createdBy: userId,
    name: 'Tools',
    transport: 'streamable-http',
    url: URL_ENTERED,
    authType: 'oauth',
    oauthClientId: 'client-1',
    oauthClientSecret: (await encryptSecret('saved-secret')).encrypted,
    ...values,
  })
  await db.insert(mcpServerOauth).values({ id: generateId(), mcpServerId: serverId, workspaceId })
}

/** The server as stored, with its secret decrypted, and whether its grant row survived. */
async function readServer() {
  const [row] = await db.select().from(mcpServers).where(eq(mcpServers.id, serverId))
  if (!row) return null
  const grants = await db
    .select({ id: mcpServerOauth.id })
    .from(mcpServerOauth)
    .where(eq(mcpServerOauth.mcpServerId, serverId))
  return {
    url: row.url,
    secret: row.oauthClientSecret ? (await decryptSecret(row.oauthClientSecret)).decrypted : null,
    headers: row.headers,
    hasGrant: grants.length > 0,
  }
}

const UNTOUCHED = { url: URL_ENTERED, secret: 'saved-secret', hasGrant: true }

beforeAll(async () => {
  Object.assign(env, { EGRESS_ALLOWED_HOSTS: '127.0.0.1' })
  await db.insert(user).values({
    id: userId,
    name: 'MCP lifecycle',
    email: `${userId}@mcp-lifecycle.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'MCP lifecycle',
    ownerId: userId,
    billedAccountUserId: userId,
  })
  await db.insert(credentialGroup).values({
    id: groupId,
    workspaceId,
    publicId: generateId(),
    name: 'Connected accounts',
    options: [],
  })
})

beforeEach(async () => {
  betweenReadAndWrite.mockReset()
  await db.delete(mcpServers).where(eq(mcpServers.workspaceId, workspaceId))
})

afterAll(async () => {
  await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
  await db.delete(user).where(eq(user.id, userId))
})

describe('saved OAuth client secret', () => {
  it.each([
    ['another host', URL_OTHER],
    ['another query string', `${URL_ENTERED}?tenant=other`],
  ])('refuses to move to %s without the secret', async (_change, url) => {
    await seedServer()

    const result = await updateMcpServer({ ...scope, allowDestinationChange: true, url })

    expect(result).toMatchObject({ success: false, errorCode: 'validation' })
    expect(await readServer()).toMatchObject(UNTOUCHED)
    expect(betweenReadAndWrite).not.toHaveBeenCalled()
  })

  it('refuses a re-registration that changes the query string without the secret', async () => {
    await seedServer()

    const result = await createMcpServer({
      workspaceId,
      userId,
      configuredBy: userId,
      name: 'Tools',
      url: `${URL_ENTERED}?tenant=other`,
      authType: 'oauth',
    })

    expect(result).toMatchObject({ success: false, errorCode: 'validation' })
    expect(await readServer()).toMatchObject(UNTOUCHED)
  })

  it('moves with the secret submitted for the new URL', async () => {
    await seedServer()

    await updateMcpServer({
      ...scope,
      allowDestinationChange: true,
      url: URL_OTHER,
      oauthClientSecret: 'new-secret',
      oauthClientSecretProvided: true,
    })

    expect(await readServer()).toMatchObject({ url: URL_OTHER, secret: 'new-secret' })
  })

  it('clears the secret when the moved server stops using the client', async () => {
    await seedServer()

    await updateMcpServer({
      ...scope,
      allowDestinationChange: true,
      url: URL_OTHER,
      authType: 'headers',
    })

    expect(await readServer()).toMatchObject({ url: URL_OTHER, secret: null })
  })

  it.each([
    ['update', () => updateMcpServer({ ...scope, allowDestinationChange: true, url: URL_OTHER })],
    [
      're-registration',
      () =>
        createMcpServer({
          workspaceId,
          userId,
          configuredBy: userId,
          name: 'Tools',
          url: `${URL_ENTERED}?tenant=other`,
          authType: 'oauth',
        }),
    ],
  ])('does not carry over a secret saved while the %s was running', async (_path, move) => {
    await seedServer({ oauthClientSecret: null })
    betweenReadAndWrite.mockImplementationOnce(async () => {
      const { encrypted } = await encryptSecret('saved-secret')
      await db
        .update(mcpServers)
        .set({ oauthClientSecret: encrypted })
        .where(eq(mcpServers.id, serverId))
    })

    expect(await move()).toMatchObject({ success: false, errorCode: 'conflict' })
    expect(await readServer()).toMatchObject(UNTOUCHED)
  })

  it('does not store a secret beside a URL set while it was being saved', async () => {
    await seedServer({ oauthClientSecret: null })
    betweenReadAndWrite.mockImplementationOnce(async () => {
      await db.update(mcpServers).set({ url: URL_OTHER }).where(eq(mcpServers.id, serverId))
    })

    const result = await updateMcpServer({
      ...scope,
      allowDestinationChange: false,
      oauthClientSecret: 'new-secret',
      oauthClientSecretProvided: true,
    })

    expect(result).toMatchObject({ success: false, errorCode: 'conflict' })
    expect(await readServer()).toMatchObject({ url: URL_OTHER, secret: null })
  })

  it('is not loaded for a connection to another URL', async () => {
    await seedServer()

    await expect(loadPreregisteredClient(serverId, URL_OTHER)).rejects.toThrow('URL changed')
    expect(await loadPreregisteredClient(serverId, URL_ENTERED)).toMatchObject({
      clientSecret: 'saved-secret',
    })
  })

  it('is loaded at the resolved form of a URL that holds an env reference', async () => {
    await seedServer({ url: `${URL_ENTERED}?tenant={{TENANT}}` })

    expect(await loadPreregisteredClient(serverId, `${URL_ENTERED}?tenant=acme`)).toMatchObject({
      clientSecret: 'saved-secret',
    })
  })

  it('does not re-register over a URL another admin replaced meanwhile', async () => {
    await seedServer({ url: `${URL_ENTERED}?tenant=old`, oauthClientSecret: null })
    betweenReadAndWrite.mockImplementationOnce(async () => {
      await db.update(mcpServers).set({ url: URL_OTHER }).where(eq(mcpServers.id, serverId))
    })

    const result = await createMcpServer({
      workspaceId,
      userId,
      configuredBy: userId,
      name: 'Tools',
      url: URL_ENTERED,
      authType: 'oauth',
    })

    expect(result).toMatchObject({ success: false, errorCode: 'conflict' })
    expect(await readServer()).toMatchObject({ url: URL_OTHER })
  })

  it('does not write back a URL another admin replaced, with its secret, meanwhile', async () => {
    await seedServer({ url: URL_OTHER })
    betweenReadAndWrite.mockImplementationOnce(async () => {
      await db.update(mcpServers).set({ url: URL_ENTERED }).where(eq(mcpServers.id, serverId))
    })

    const result = await updateMcpServer({
      ...scope,
      allowDestinationChange: true,
      url: URL_OTHER,
      oauthClientId: 'client-2',
      oauthClientIdProvided: true,
    })

    expect(result).toMatchObject({ success: false, errorCode: 'conflict' })
    expect(await readServer()).toMatchObject(UNTOUCHED)
  })
})

describe('Credential Group server', () => {
  const managed = { credentialGroupId: groupId, managedConnectorId: 'databricks' } as const

  it.each([
    [
      'an update',
      () =>
        updateMcpServer({
          ...scope,
          allowDestinationChange: true,
          headers: { Authorization: 'Bearer planted' },
        }),
    ],
    ['a deletion', () => deleteMcpServer(scope)],
  ])('refuses %s and leaves its grant alone', async (_action, act) => {
    await seedServer(managed)

    expect(await act()).toMatchObject({ success: false, errorCode: 'conflict' })
    expect(await readServer()).toMatchObject({ ...UNTOUCHED, headers: {} })
    expect(betweenReadAndWrite).not.toHaveBeenCalled()
  })

  it.each([
    [
      'an update',
      () => updateMcpServer({ ...scope, allowDestinationChange: true, url: URL_OTHER }),
    ],
    ['a deletion', () => deleteMcpServer(scope)],
    [
      're-registration',
      () =>
        createMcpServer({
          workspaceId,
          userId,
          configuredBy: userId,
          name: 'Tools',
          url: `${URL_ENTERED}?tenant=other`,
          authType: 'oauth',
        }),
    ],
  ])('refuses %s of a server it took over meanwhile', async (_action, act) => {
    await seedServer({ oauthClientSecret: null })
    betweenReadAndWrite.mockImplementationOnce(async () => {
      await db.update(mcpServers).set(managed).where(eq(mcpServers.id, serverId))
    })

    expect(await act()).toMatchObject({ success: false, errorCode: 'conflict' })
    expect(await readServer()).toMatchObject({ url: URL_ENTERED, hasGrant: true })
  })

  it('keeps its secret on another path of the same host, and refuses another host without it', async () => {
    const host = 'https://acme.cloud.databricks.com'
    const connector = {
      workspaceId,
      credentialGroupId: groupId,
      connectorId: 'databricks',
    } as const
    const readSecrets = () =>
      db
        .select({ url: mcpServers.url, secret: mcpServers.oauthClientSecret })
        .from(mcpServers)
        .where(and(eq(mcpServers.workspaceId, workspaceId), isNull(mcpServers.deletedAt)))
    await seedServer({ ...managed, url: `${host}/api/2.0/mcp/sql` })
    const [{ secret }] = await readSecrets()

    await updateManagedMcpConnector({ ...connector, input: { url: `${host}/api/2.0/mcp/genie` } })
    const moved = [{ url: `${host}/api/2.0/mcp/genie`, secret }]
    expect(await readSecrets()).toEqual(moved)

    await expect(
      updateManagedMcpConnector({
        ...connector,
        input: { url: 'https://planted.databricksapps.com/mcp' },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(await readSecrets()).toEqual(moved)
  })

  it('is called with the member grant and the call headers, never a stored header', async () => {
    const received: Array<Record<string, unknown>> = []
    const host = createServer((request, response) => {
      const { authorization, 'x-stored': stored, 'x-call': call } = request.headers
      received.push({ authorization, stored, call })
      response.writeHead(500).end('refused by the fixture')
    })
    await new Promise<void>((resolve) => host.listen(0, '127.0.0.1', resolve))
    try {
      const address = host.address()
      if (!address || typeof address === 'string') throw new Error('MCP fixture failed to bind')
      await seedServer({
        ...managed,
        url: `http://127.0.0.1:${address.port}/mcp`,
        headers: { Authorization: 'Bearer planted', 'X-Stored': 'planted' },
      })
      const memberGrant: OAuthClientProvider = {
        redirectUrl: 'http://localhost/callback',
        clientMetadata: { redirect_uris: ['http://localhost/callback'] },
        clientInformation: () => ({ client_id: 'client-1' }),
        tokens: () => ({ access_token: 'member-token', token_type: 'Bearer' }),
        saveTokens: () => {},
        redirectToAuthorization: () => {},
        saveCodeVerifier: () => {},
        codeVerifier: () => '',
      }

      await expect(
        mcpService.executeManagedMcpTool({
          connectionId: generateId(),
          serverId,
          scope: { kind: 'workspace', workspaceId },
          toolCall: { name: 'echo', arguments: {} },
          loadAuthProvider: async () => memberGrant,
          extraHeaders: { 'X-Call': 'sent' },
        })
      ).rejects.toThrow('refused by the fixture')

      expect(received[0]).toEqual({
        authorization: 'Bearer member-token',
        stored: undefined,
        call: 'sent',
      })
    } finally {
      await new Promise<void>((resolve) => {
        host.close(() => resolve())
        host.closeAllConnections()
      })
    }
  })
})
