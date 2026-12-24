/**
 * Custom MCP sources against real Postgres: which servers a source may name, that built-in reads
 * survive a custom server, and every reason a call is refused, sent for approval or withheld.
 */
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  assistantToolPermission,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  type ManagedMcpToolSnapshot,
  mcpServers,
  member,
  organization,
  organizationMcpSource,
  organizationMcpTool,
  organizationSearchIntegration,
  user,
} from '@sim/db/schema'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { readAssistantToolPermissionsContract } from '@/lib/api/contracts/assistant-actions'
import {
  readOrganizationToolPermissions,
  updateOrganizationToolPermissions,
} from '@/lib/assistant-actions/application/tool-permissions'
import type { AssistantToolPermissionChange } from '@/lib/assistant-actions/types'
import {
  listPersonalOrganizationAccounts,
  reconnectPersonalOrganizationAccount,
} from '@/lib/credential-groups/application/personal-organization-accounts'
import { getCredentialGroupMcpOAuthContextForEnrollment } from '@/lib/credential-groups/enrollments'
import { getCredentialGroup } from '@/lib/credential-groups/service'
import { loadScopedManagedMcpRuntimeCredential } from '@/lib/credentials/managed-mcp'
import { type CustomMcpCallBinding, runCustomMcpCall } from '@/lib/custom-mcp/call'
import { customMcpDefinitionHash, customMcpToolKey } from '@/lib/custom-mcp/tool-policy'

const { isAvailable } = vi.hoisted(() => ({ isAvailable: vi.fn(async () => true) }))
/** The plan check reads billing, which a self-hosted test database does not have. */
vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: isAvailable,
}))

const organizationId = generateId()
const otherOrganizationId = generateId()
const ownerId = generateId()
const otherUserId = generateId()
const groupId = generateId()
const otherGroupId = generateId()
const enrollmentId = generateId()
const serverId = generateId()
const secondServerId = generateId()
const builtInServerId = generateId()
const otherServerId = generateId()
const sourceId = generateId()
const credentialId = `mcp-cg-${generateId()}`
const principal: SessionPrincipal = { kind: 'session', userId: ownerId, sessionId: generateId() }

const readTool: ManagedMcpToolSnapshot = {
  name: 'find_contract',
  description: 'Finds contracts',
  inputSchema: { type: 'object', properties: { query: { type: 'string' } } },
  declaredReadOnly: true,
}
const writeTool: ManagedMcpToolSnapshot = {
  name: 'update_contract',
  description: 'Updates a contract',
  inputSchema: { type: 'object', properties: { id: { type: 'string' } } },
}
const changedWriteTool = { ...writeTool, description: 'Updates or deletes a contract' }

function server(id: string, owner: string, group: string, managedConnectorId: string) {
  return {
    id,
    organizationId: owner,
    credentialGroupId: group,
    managedConnectorId,
    name: `Fixture ${managedConnectorId}`,
    transport: 'streamable-http',
    url: `https://${id}.example.test/mcp`,
    authType: 'oauth',
  }
}

async function sortTool(
  tool: ManagedMcpToolSnapshot,
  effect: 'read' | 'write',
  defaultPolicy: 'allow' | 'ask' | 'block',
  revision: number
) {
  const decision = {
    effect,
    defaultPolicy,
    revision,
    definitionHash: customMcpDefinitionHash(tool),
    declaredReadOnly: tool.declaredReadOnly ?? null,
  }
  await db
    .insert(organizationMcpTool)
    .values({ sourceId, name: tool.name, ...decision })
    .onConflictDoUpdate({
      target: [organizationMcpTool.sourceId, organizationMcpTool.name],
      set: decision,
    })
}

async function setApproved(approved: boolean) {
  await db
    .insert(organizationSearchIntegration)
    .values({ organizationId, connectorType: `custom_mcp:${sourceId}`, approved })
    .onConflictDoUpdate({
      target: [
        organizationSearchIntegration.organizationId,
        organizationSearchIntegration.connectorType,
      ],
      set: { approved },
    })
}

function run(
  toolName: string,
  options: {
    tools?: ManagedMcpToolSnapshot[]
    surface?: 'search' | 'assistant' | 'unattended'
    approved?: CustomMcpCallBinding
    userId?: string
    args?: Record<string, unknown>
    send?: () => Promise<string>
  } = {}
) {
  const send = vi.fn(options.send ?? (async () => 'result'))
  const listTools = vi.fn(async () => options.tools ?? [readTool, writeTool])
  const outcome = runCustomMcpCall({
    call: {
      organizationId,
      userId: options.userId ?? ownerId,
      credentialId,
      toolName,
      args: options.args ?? { id: 'one' },
      surface: options.surface ?? 'assistant',
    },
    approved: options.approved,
    listTools,
    send,
  })
  return { outcome, send, listTools }
}

async function askForApproval(toolName: string) {
  const outcome = await run(toolName).outcome
  if (outcome.status !== 'needs_approval') throw new Error('Fixture call did not ask')
  return outcome.binding
}

const input = { organizationId, credentialId }
const readSettings = () => readOrganizationToolPermissions.execute({ principal, input })
async function saveSetting(change: AssistantToolPermissionChange) {
  const { revision, toolsVersion } = await readSettings()
  return updateOrganizationToolPermissions.execute({
    principal,
    input: { ...input, revision, toolsVersion, change },
  })
}
const setTool = (tool: ManagedMcpToolSnapshot, policy: 'allow' | 'ask' | 'block') =>
  saveSetting({ kind: 'tool', toolId: customMcpToolKey(sourceId, tool.name), policy })
const policyOf = async (tool: ManagedMcpToolSnapshot) =>
  (await readSettings()).tools.find((entry) => entry.name === tool.name)?.policy

async function rejectionCode(write: Promise<unknown>) {
  return write.then(
    () => 'accepted',
    (error: unknown) => getPostgresErrorCode(error)
  )
}

beforeAll(async () => {
  await db.insert(user).values(
    [ownerId, otherUserId].map((id) => ({
      id,
      email: `${id}@example.test`,
      name: 'Custom MCP fixture',
      emailVerified: true,
      createdAt: new Date(),
      updatedAt: new Date(),
    }))
  )
  await db.insert(organization).values(
    [organizationId, otherOrganizationId].map((id) => ({
      id,
      name: 'Custom MCP fixture',
      slug: id,
      createdAt: new Date(),
    }))
  )
  await db.insert(credentialGroup).values(
    [
      [groupId, organizationId],
      [otherGroupId, otherOrganizationId],
    ].map(([id, owner]) => ({
      id: id ?? '',
      organizationId: owner,
      publicId: generateId(),
      name: 'Custom MCP fixture',
      options: [],
    }))
  )
  await db.insert(credentialGroupEnrollment).values({
    id: enrollmentId,
    userId: ownerId,
    credentialGroupId: groupId,
    email: `${ownerId}@example.test`,
    status: 'completed',
    invitationExpiresAt: new Date(Date.now() + 60_000),
    invitedAt: new Date(),
  })
  await db
    .insert(mcpServers)
    .values([
      server(serverId, organizationId, groupId, 'custom'),
      server(secondServerId, organizationId, groupId, 'custom'),
      server(builtInServerId, organizationId, groupId, 'granola'),
      server(otherServerId, otherOrganizationId, otherGroupId, 'custom'),
    ])
  await db.insert(organizationMcpSource).values({
    id: sourceId,
    mcpServerId: serverId,
    organizationId,
    authorizationServer: 'https://sign-in.example.test',
    setupCompletedAt: new Date(),
    searchSetup: { searches: [] },
    searchSetupRevision: 1,
  })
})

beforeEach(async () => {
  isAvailable.mockResolvedValue(true)
  await setApproved(true)
  await db.delete(credential).where(eq(credential.id, credentialId))
  await db.delete(organizationMcpTool).where(eq(organizationMcpTool.sourceId, sourceId))
  await db
    .update(organizationMcpSource)
    .set({ setupCompletedAt: new Date() })
    .where(eq(organizationMcpSource.id, sourceId))
  await db.update(mcpServers).set({ enabled: true }).where(eq(mcpServers.id, serverId))
  await db
    .delete(assistantToolPermission)
    .where(eq(assistantToolPermission.organizationId, organizationId))
  await db.delete(member).where(eq(member.organizationId, organizationId))
  await db.insert(member).values(
    [ownerId, otherUserId].map((userId) => ({
      id: generateId(),
      userId,
      organizationId,
      role: 'member',
    }))
  )
  await db.insert(credential).values({
    id: credentialId,
    organizationId,
    type: 'managed_mcp',
    createdBy: null,
    displayName: 'Fixture account',
    credentialGroupEnrollmentId: enrollmentId,
    mcpServerId: serverId,
    mcpOauthConfigVersion: 1,
    managedOauthStatus: 'active',
    encryptedOauthTokenSet: 'fixture-not-a-provider-token',
    mcpTools: [readTool, writeTool],
    grantedAt: new Date(),
  })
  await sortTool(readTool, 'read', 'allow', 1)
  await sortTool(writeTool, 'write', 'ask', 2)
})

afterAll(async () => {
  await db
    .delete(organization)
    .where(inArray(organization.id, [organizationId, otherOrganizationId]))
  await db.delete(user).where(inArray(user.id, [ownerId, otherUserId]))
})

describe('custom MCP storage', () => {
  it.each([
    ['a built-in server', builtInServerId, 'custom', '23503'],
    ['a built-in server under its own connector', builtInServerId, 'granola', '23514'],
    ["another organization's server", otherServerId, 'custom', '23503'],
  ])('refuses a source for %s', async (_, mcpServerId, managedConnectorId, code) => {
    expect(
      await rejectionCode(
        db
          .insert(organizationMcpSource)
          .values({ id: generateId(), mcpServerId, organizationId, managedConnectorId })
      )
    ).toBe(code)
  })

  it('allows many custom servers but still one live server per built-in connector', async () => {
    expect(
      await rejectionCode(
        db.insert(mcpServers).values(server(generateId(), organizationId, groupId, 'granola'))
      )
    ).toBe('23505')
    const custom = await db
      .select({ id: mcpServers.id })
      .from(mcpServers)
      .where(
        and(eq(mcpServers.credentialGroupId, groupId), eq(mcpServers.managedConnectorId, 'custom'))
      )
    expect(custom).toHaveLength(2)
  })

  it('refuses half a decision about a tool', async () => {
    expect(
      await rejectionCode(
        db.insert(organizationMcpTool).values({ sourceId, name: 'half', effect: 'write' })
      )
    ).toBe('23514')
  })
})

describe('built-in paths beside a custom server', () => {
  it('lists the built-in servers alone', async () => {
    const group = await getCredentialGroup({ kind: 'organization', organizationId }, groupId)
    expect(group?.mcpServers.map((entry) => entry.id)).toEqual([builtInServerId])
  })

  it('does not offer to reconnect a custom account', async () => {
    const { accounts } = await listPersonalOrganizationAccounts.execute({ principal, input: {} })
    expect(accounts).toMatchObject([{ credentialId, canReconnect: false }])
    await expect(
      reconnectPersonalOrganizationAccount.execute({ principal, input: { credentialId } })
    ).rejects.toMatchObject({ code: 'validation' })
  })

  it('does not connect or load a custom account', async () => {
    const identity = {
      organizationId,
      credentialGroupId: groupId,
      enrollmentId,
      email: `${ownerId}@example.test`,
      userId: ownerId,
    }
    expect(await getCredentialGroupMcpOAuthContextForEnrollment(identity, serverId)).toBeNull()
    expect(
      (await getCredentialGroupMcpOAuthContextForEnrollment(identity, builtInServerId))?.server.id
    ).toBe(builtInServerId)
    await expect(
      loadScopedManagedMcpRuntimeCredential(
        credentialId,
        { kind: 'organization', organizationId },
        ownerId
      )
    ).rejects.toMatchObject({ statusCode: 403 })
  })
})

describe('calls to a custom source', () => {
  it('runs an allowed read and asks before a write', async () => {
    const read = run(readTool.name)
    expect(await read.outcome).toEqual({ status: 'completed', result: 'result' })
    const write = run(writeTool.name)
    expect((await write.outcome).status).toBe('needs_approval')
    expect(write.send).not.toHaveBeenCalled()
  })

  it.each<[string, () => Promise<unknown>, () => ReturnType<typeof run>, string]>([
    [
      'the source is not set up',
      () =>
        db
          .update(organizationMcpSource)
          .set({ setupCompletedAt: null })
          .where(eq(organizationMcpSource.id, sourceId)),
      () => run(readTool.name),
      'This source is not available.',
    ],
    [
      'an admin turned the source off',
      () => setApproved(false),
      () => run(readTool.name),
      'This source is not available.',
    ],
    [
      'the source was never turned on',
      () =>
        db
          .delete(organizationSearchIntegration)
          .where(eq(organizationSearchIntegration.organizationId, organizationId)),
      () => run(readTool.name),
      'This source is not available.',
    ],
    [
      'the server is disabled',
      () => db.update(mcpServers).set({ enabled: false }).where(eq(mcpServers.id, serverId)),
      () => run(readTool.name),
      'This source is not available.',
    ],
    [
      'the organization no longer has connected accounts',
      async () => isAvailable.mockResolvedValue(false),
      () => run(readTool.name),
      'Organization connected accounts are unavailable.',
    ],
    [
      'the connection expired',
      () =>
        db
          .update(credential)
          .set({ managedOauthStatus: 'needs_reauth', encryptedOauthTokenSet: null })
          .where(eq(credential.id, credentialId)),
      () => run(readTool.name),
      'Reconnect your account to use this source.',
    ],
    [
      'no admin has sorted the tool',
      () =>
        db
          .update(organizationMcpTool)
          .set({ effect: null, defaultPolicy: null, definitionHash: null, revision: 0 })
          .where(
            and(
              eq(organizationMcpTool.sourceId, sourceId),
              eq(organizationMcpTool.name, readTool.name)
            )
          ),
      () => run(readTool.name),
      'An admin has not reviewed this tool yet.',
    ],
    [
      'the server now says a read tool can write',
      async () => {},
      () => run(readTool.name, { tools: [{ ...readTool, declaredReadOnly: false }] }),
      'An admin has not reviewed this tool yet.',
    ],
    [
      'the account does not list the tool',
      async () => {},
      () => run(readTool.name, { tools: [writeTool] }),
      'This tool is not available to your account.',
    ],
    [
      'a tool set to Ask runs unattended',
      async () => {},
      () => run(writeTool.name, { surface: 'unattended' }),
      'This tool needs approval, so it cannot run unattended.',
    ],
    [
      'Search uses a write tool',
      () => sortTool(writeTool, 'write', 'allow', 3),
      () => run(writeTool.name, { surface: 'search' }),
      'This tool cannot be used in Search.',
    ],
    [
      'the person blocked the tool, even in Search',
      () => setTool(readTool, 'block'),
      () => run(readTool.name, { surface: 'search' }),
      'This tool is blocked.',
    ],
    [
      'an admin blocks a tool the person allowed',
      async () => {
        await setTool(writeTool, 'allow')
        await sortTool(writeTool, 'write', 'block', 3)
      },
      () => run(writeTool.name),
      'This tool is blocked.',
    ],
    [
      'the account belongs to someone else',
      async () => {},
      () => run(readTool.name, { userId: otherUserId }),
      'Connected account not found',
    ],
    [
      'the person left the organization',
      () => db.delete(member).where(eq(member.userId, ownerId)),
      () => run(readTool.name),
      'Connected account not found',
    ],
  ])('refuses without calling the server when %s', async (_, arrange, act, message) => {
    await arrange()
    const { outcome, send } = act()
    await expect(outcome).rejects.toThrow(message)
    expect(send).not.toHaveBeenCalled()
  })

  it('does not contact the server at all while the source is off', async () => {
    await db.update(mcpServers).set({ enabled: false }).where(eq(mcpServers.id, serverId))
    const { outcome, listTools } = run(readTool.name)
    await expect(outcome).rejects.toThrow('This source is not available.')
    expect(listTools).not.toHaveBeenCalled()
  })

  it('keeps a changed read tool on, and asks again for a changed write tool', async () => {
    await sortTool(writeTool, 'write', 'allow', 3)
    const tools = [{ ...readTool, description: 'Finds contracts and clauses' }, changedWriteTool]
    expect((await run(readTool.name, { tools }).outcome).status).toBe('completed')
    expect((await run(writeTool.name).outcome).status).toBe('completed')
    expect((await run(writeTool.name, { tools }).outcome).status).toBe('needs_approval')
    await setTool(writeTool, 'allow')
    expect((await run(writeTool.name, { tools }).outcome).status).toBe('needs_approval')
  })

  it('asks again when a write tool changes a field named __proto__', async () => {
    const withField = (type: string): ManagedMcpToolSnapshot => ({
      ...writeTool,
      inputSchema: JSON.parse(`{"type":"object","properties":{"__proto__":{"type":"${type}"}}}`),
    })
    await sortTool(withField('string'), 'write', 'allow', 3)
    expect((await run(writeTool.name, { tools: [withField('string')] }).outcome).status).toBe(
      'completed'
    )
    expect((await run(writeTool.name, { tools: [withField('object')] }).outcome).status).toBe(
      'needs_approval'
    )
  })

  it('honours an approval while nothing has changed', async () => {
    const approved = await askForApproval(writeTool.name)
    expect(await run(writeTool.name, { approved }).outcome).toEqual({
      status: 'completed',
      result: 'result',
    })
  })

  it.each<[string, () => Promise<unknown>, ManagedMcpToolSnapshot]>([
    ['the tool', async () => {}, changedWriteTool],
    ["the admin's decision", () => sortTool(writeTool, 'write', 'ask', 3), writeTool],
    [
      'the connection',
      () =>
        db
          .update(credential)
          .set({ grantedAt: new Date(Date.now() + 1000) })
          .where(eq(credential.id, credentialId)),
      writeTool,
    ],
  ])('refuses an approval after %s changed', async (_, arrange, tool) => {
    const approved = await askForApproval(writeTool.name)
    await arrange()
    const { outcome, send } = run(writeTool.name, { approved, tools: [tool] })
    await expect(outcome).rejects.toMatchObject({ code: 'conflict' })
    expect(send).not.toHaveBeenCalled()
  })

  it('refuses an approval for different arguments', async () => {
    const approved = await askForApproval(writeTool.name)
    const { outcome, send } = run(writeTool.name, { approved, args: { id: 'two' } })
    await expect(outcome).rejects.toMatchObject({ code: 'conflict' })
    expect(send).not.toHaveBeenCalled()
  })

  it.each<[string, () => Promise<unknown>, string]>([
    ['the admin changes the tool', () => sortTool(readTool, 'read', 'allow', 3), 'forbidden'],
    ['the person sets the tool to Ask', () => setTool(readTool, 'ask'), 'forbidden'],
    [
      'access cannot be rechecked',
      async () => isAvailable.mockRejectedValue(new Error('database unavailable')),
      'internal',
    ],
  ])('says the call ran and withholds the result when %s meanwhile', async (_, change, code) => {
    const { outcome } = run(readTool.name, {
      send: async () => {
        await change()
        return 'secret'
      },
    })
    await expect(outcome).rejects.toMatchObject({
      code,
      message: expect.stringContaining('The call ran'),
    })
  })

  it('withholds the result when access ends during the call', async () => {
    const { outcome, send } = run(readTool.name, {
      send: async () => {
        await db.update(mcpServers).set({ enabled: false }).where(eq(mcpServers.id, serverId))
        return 'secret'
      },
    })
    await expect(outcome).rejects.toThrow('its result is withheld')
    expect(send).toHaveBeenCalledTimes(1)
  })
})

describe('settings for a custom source', () => {
  it("starts at the admin's default and returns to Ask when the admin changes the tool", async () => {
    expect(await policyOf(writeTool)).toBe('ask')
    await setTool(writeTool, 'allow')
    expect(await policyOf(writeTool)).toBe('allow')
    await sortTool(writeTool, 'write', 'allow', 3)
    expect(await policyOf(writeTool)).toBe('ask')
  })

  it("does not let a person loosen an admin's block", async () => {
    await sortTool(writeTool, 'write', 'block', 3)
    await expect(setTool(writeTool, 'allow')).rejects.toMatchObject({ code: 'forbidden' })
    await saveSetting({ kind: 'group', effect: 'write', policy: 'allow' })
    expect(await policyOf(writeTool)).toBe('block')
  })

  it('keeps the settings response valid for an oversized tool from the server', async () => {
    await db
      .update(credential)
      .set({ mcpTools: [{ ...readTool, description: 'x'.repeat(30_000) }, writeTool] })
      .where(eq(credential.id, credentialId))
    const settings = await readSettings()
    expect(() => readAssistantToolPermissionsContract.response.schema.parse(settings)).not.toThrow()
    expect(
      await rejectionCode(
        db.insert(organizationMcpTool).values({ sourceId, name: 'x'.repeat(129) })
      )
    ).toBe('23514')
  })

  it('keeps a group block on a tool the admin was blocking and later allows', async () => {
    await sortTool(writeTool, 'write', 'block', 3)
    await saveSetting({ kind: 'group', effect: 'write', policy: 'block' })
    await sortTool(writeTool, 'write', 'allow', 4)
    expect(await policyOf(writeTool)).toBe('block')
  })

  it('accepts a choice after the server lists the same tools in another order', async () => {
    const { revision, toolsVersion } = await readSettings()
    await db
      .update(credential)
      .set({ mcpTools: [writeTool, readTool] })
      .where(eq(credential.id, credentialId))
    await updateOrganizationToolPermissions.execute({
      principal,
      input: {
        ...input,
        revision,
        toolsVersion,
        change: { kind: 'group', effect: 'write', policy: 'allow' },
      },
    })
    expect(await policyOf(writeTool)).toBe('allow')
  })

  it('refuses a choice made on tools that changed after they were shown', async () => {
    const { revision, toolsVersion } = await readSettings()
    await db
      .update(credential)
      .set({ mcpTools: [readTool, changedWriteTool] })
      .where(eq(credential.id, credentialId))
    await expect(
      updateOrganizationToolPermissions.execute({
        principal,
        input: {
          ...input,
          revision,
          toolsVersion,
          change: { kind: 'group', effect: 'write', policy: 'allow' },
        },
      })
    ).rejects.toMatchObject({ code: 'conflict' })
    expect(await policyOf(writeTool)).toBe('ask')
  })

  it('limits a group change to the tools already reviewed', async () => {
    await saveSetting({ kind: 'group', effect: 'write', policy: 'block' })
    const laterTool = { ...writeTool, name: 'archive_contract' }
    await sortTool(laterTool, 'write', 'ask', 3)
    await db
      .update(credential)
      .set({ mcpTools: [readTool, writeTool, laterTool] })
      .where(eq(credential.id, credentialId))
    expect(await policyOf(writeTool)).toBe('block')
    expect(await policyOf(laterTool)).toBe('ask')
  })
})
