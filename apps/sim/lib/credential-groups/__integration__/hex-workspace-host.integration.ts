/**
 * Moving an organization's Hex provider to another hex.tech workspace host, against real Postgres:
 * the server row is replaced, member grants for the old host are retired, and hosts outside
 * hex.tech are refused without touching anything. Only the DNS-resolving SSRF check is skipped,
 * because the fixture hosts need not resolve.
 */
import { db } from '@sim/db'
import {
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  mcpServers,
  organization,
  user,
} from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createManagedMcpConnector,
  loadOrganizationHexHost,
  ManagedMcpConnectorError,
  updateManagedMcpConnector,
} from '@/lib/credential-groups/managed-mcp-service'

vi.mock('@/lib/mcp/domain-check', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/mcp/domain-check')>()),
  validateMcpServerSsrf: async () => '203.0.113.10',
}))

const organizationId = generateId()
const userId = generateId()
const groupId = generateId()
const enrollmentId = generateId()
const email = `${userId}@example.test`
const target = { organizationId, credentialGroupId: groupId }

const hexServers = () =>
  db
    .select({
      id: mcpServers.id,
      url: mcpServers.url,
      deletedAt: mcpServers.deletedAt,
      oauthConfigVersion: mcpServers.oauthConfigVersion,
    })
    .from(mcpServers)
    .where(
      and(eq(mcpServers.organizationId, organizationId), eq(mcpServers.managedConnectorId, 'hex'))
    )

/** A member's live Hex grant on the given server. */
async function connectMember(mcpServerId: string): Promise<string> {
  const id = `mcp-cg-${generateId()}`
  await db.insert(credential).values({
    id,
    organizationId,
    type: 'managed_mcp',
    displayName: 'Hex',
    credentialGroupEnrollmentId: enrollmentId,
    mcpServerId,
    managedOauthStatus: 'active',
    encryptedOauthTokenSet: 'fixture-token-set',
    mcpTools: [],
    grantedAt: new Date(),
  })
  return id
}

beforeAll(async () => {
  await db.insert(user).values({
    id: userId,
    name: 'Hex host fixture',
    email,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(organization).values({
    id: organizationId,
    name: 'Hex host fixture',
    slug: organizationId,
    createdAt: new Date(),
  })
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId: generateId(),
    name: 'Connected accounts',
    options: [],
  })
  await db.insert(credentialGroupEnrollment).values({
    id: enrollmentId,
    credentialGroupId: groupId,
    userId,
    email,
    status: 'completed',
    invitationExpiresAt: new Date(Date.now() + 3_600_000),
    invitedAt: new Date(),
    createdBy: userId,
  })
})

beforeEach(async () => {
  await db.delete(credential).where(eq(credential.organizationId, organizationId))
  await db.delete(mcpServers).where(eq(mcpServers.organizationId, organizationId))
})

afterAll(async () => {
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(eq(user.id, userId))
})

describe('Hex workspace host', () => {
  it('adds Hex on app.hex.tech when no host is given, and on the typed host when one is', async () => {
    await createManagedMcpConnector({ ...target, userId, input: { connectorId: 'hex' } })
    expect(await loadOrganizationHexHost(organizationId, groupId)).toBe('app.hex.tech')

    await db.delete(mcpServers).where(eq(mcpServers.organizationId, organizationId))
    await createManagedMcpConnector({
      ...target,
      userId,
      input: { connectorId: 'hex', host: 'https://Acme.hex.tech/workspace/' },
    })
    expect(await hexServers()).toEqual([
      expect.objectContaining({ url: 'https://acme.hex.tech/mcp', deletedAt: null }),
    ])
  })

  it('moves to another host and retires every member grant made on the old one', async () => {
    const { mcpServer } = await createManagedMcpConnector({
      ...target,
      userId,
      input: { connectorId: 'hex' },
    })
    const grant = await connectMember(mcpServer.id)

    const result = await updateManagedMcpConnector({
      ...target,
      connectorId: 'hex',
      input: { url: 'eu.hex.tech' },
    })

    expect(result.retiredMcpConnectionIds).toEqual([grant])
    expect([...result.resetMcpServerIds].sort()).toEqual([mcpServer.id, result.mcpServer.id].sort())
    expect(await loadOrganizationHexHost(organizationId, groupId)).toBe('eu.hex.tech')
    const servers = await hexServers()
    expect(servers.find((row) => row.id === mcpServer.id)?.deletedAt).not.toBeNull()
    expect(servers.find((row) => row.id === result.mcpServer.id)).toMatchObject({
      url: 'https://eu.hex.tech/mcp',
      deletedAt: null,
    })
    const [retired] = await db
      .select({ status: credential.managedOauthStatus, revokedAt: credential.revokedAt })
      .from(credential)
      .where(eq(credential.id, grant))
    expect(retired?.status).toBe('revoked')
    expect(retired?.revokedAt).not.toBeNull()
  })

  it('revives the original row with a new configuration version when moved back', async () => {
    const { mcpServer } = await createManagedMcpConnector({
      ...target,
      userId,
      input: { connectorId: 'hex' },
    })
    const [original] = await hexServers()
    await updateManagedMcpConnector({
      ...target,
      connectorId: 'hex',
      input: { url: 'eu.hex.tech' },
    })

    const back = await updateManagedMcpConnector({
      ...target,
      connectorId: 'hex',
      input: { url: 'app.hex.tech' },
    })

    expect(back.mcpServer.id).toBe(mcpServer.id)
    const revived = (await hexServers()).find((row) => row.id === mcpServer.id)
    expect(revived).toMatchObject({ url: 'https://app.hex.tech/mcp', deletedAt: null })
    expect(revived?.oauthConfigVersion).toBeGreaterThan(original?.oauthConfigVersion ?? 0)
  })

  it.each(['example.com', 'docs.hex.tech'])(
    'refuses %s and leaves the provider and its grants untouched',
    async (host) => {
      const { mcpServer } = await createManagedMcpConnector({
        ...target,
        userId,
        input: { connectorId: 'hex' },
      })
      const grant = await connectMember(mcpServer.id)
      const before = await hexServers()

      const error = await updateManagedMcpConnector({
        ...target,
        connectorId: 'hex',
        input: { url: host },
      }).catch((caught: unknown) => caught)

      expect(error).toBeInstanceOf(ManagedMcpConnectorError)
      expect(error).toMatchObject({ code: 'validation' })
      expect(await hexServers()).toEqual(before)
      const [kept] = await db
        .select({ status: credential.managedOauthStatus })
        .from(credential)
        .where(eq(credential.id, grant))
      expect(kept?.status).toBe('active')
    }
  )
})
