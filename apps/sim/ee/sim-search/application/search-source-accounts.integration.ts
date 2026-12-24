/**
 * Disconnecting everyone's accounts while removing a Search source, against real Postgres: which
 * accounts belong to a source, and that nothing else is touched.
 */
import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  auditLog,
  credential,
  credentialGroup,
  mcpServers,
  member,
  permissionGroup,
  user,
} from '@sim/db/schema'
import { createDeferred } from '@sim/testing'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', async (original) => ({
  ...(await original<typeof import('@/lib/core/config/env-flags')>()),
  isAccessControlEnabled: true,
}))
vi.hoisted(() => {
  Object.assign(process.env, {
    JIRA_CLIENT_ID: 'source-accounts-fixture-client',
    JIRA_CLIENT_SECRET: 'source-accounts-fixture-client-secret',
    GOOGLE_CLIENT_ID: 'source-accounts-google-fixture-client',
    GOOGLE_CLIENT_SECRET: 'source-accounts-google-fixture-secret',
    SALESFORCE_CLIENT_ID: 'source-accounts-salesforce-fixture-client',
    SALESFORCE_CLIENT_SECRET: 'source-accounts-salesforce-fixture-secret',
    HUBSPOT_MCP_CLIENT_ID: 'fixture-shared-client',
    HUBSPOT_MCP_CLIENT_SECRET: 'fixture-shared-secret',
  })
})

import {
  credentialId,
  docsCredentialId,
  driveCredentialId,
  enrollmentId,
  groupId,
  jiraCredentialId,
  organizationId,
  otherCredentialId,
  otherOrganizationId,
  ownerId as memberId,
  principal as memberSession,
  registerToolPermissionsFixture,
  secondCredentialId,
  sheetsCredentialId,
} from '@/lib/assistant-actions/tool-permissions.test-helpers'
import { createManagedMcpConnector } from '@/lib/credential-groups/managed-mcp-service'
import {
  approveSearchIntegration,
  readSearchIntegrationAccounts,
} from '@/ee/sim-search/application/search-integrations'

registerToolPermissionsFixture()

const adminId = generateId()
const admin: SessionPrincipal = { kind: 'session', userId: adminId, sessionId: generateId() }
const gmailIds = [credentialId, secondCredentialId, otherCredentialId]

const people = async (connectorType: string) =>
  (
    await readSearchIntegrationAccounts.execute({
      principal: admin,
      input: { organizationId, connectorType, owners: 'everyone' },
    })
  ).people

const remove = (connectorType: string, disconnectAccounts?: boolean) =>
  approveSearchIntegration.execute({
    principal: admin,
    input: { organizationId, connectorType, approved: false, disconnectAccounts },
  })

const statuses = async (ids: string[]) =>
  Object.fromEntries(
    (
      await db
        .select({ id: credential.id, status: credential.managedOauthStatus })
        .from(credential)
        .where(inArray(credential.id, ids))
    ).map((row) => [row.id, row.status])
  )

const savedAccount = async (providerId: string, createdBy: string, organization: string) => {
  const id = generateId()
  await db.insert(credential).values({
    id,
    organizationId: organization,
    createdBy,
    type: 'service_account',
    providerId,
    displayName: 'Saved account fixture',
    encryptedServiceAccountKey: 'fixture',
  })
  return id
}

const exists = async (id: string) =>
  (await db.select({ id: credential.id }).from(credential).where(eq(credential.id, id))).length > 0

describe('Search source accounts', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values({
      id: adminId,
      name: 'Source accounts admin',
      email: `${adminId}@example.test`,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await db
      .insert(member)
      .values({ id: generateId(), userId: adminId, organizationId, role: 'owner' })
  })

  afterEach(async () => {
    await db
      .update(credential)
      .set({ managedOauthStatus: 'active', revokedAt: null })
      .where(
        and(eq(credential.organizationId, organizationId), eq(credential.type, 'managed_oauth'))
      )
    await db
      .delete(credential)
      .where(
        and(
          eq(credential.type, 'service_account'),
          inArray(credential.organizationId, [organizationId, otherOrganizationId])
        )
      )
    await db.delete(permissionGroup).where(eq(permissionGroup.organizationId, organizationId))
    await db.delete(auditLog).where(eq(auditLog.actorId, adminId))
  })

  afterAll(async () => {
    await db.delete(user).where(eq(user.id, adminId))
  })

  it('counts people once, includes accounts waiting to reconnect, and leaves out disconnected ones', async () => {
    expect(await people('gmail')).toBe(2)
    await db
      .update(credential)
      .set({ managedOauthStatus: 'needs_reauth' })
      .where(eq(credential.id, otherCredentialId))
    expect(await people('gmail')).toBe(2)
    await db
      .update(credential)
      .set({ managedOauthStatus: 'revoked', revokedAt: new Date() })
      .where(eq(credential.id, otherCredentialId))
    expect(await people('gmail')).toBe(1)
    expect(await people('gitlab')).toBe(0)
  })

  it('keeps every account connected unless the admin asks to disconnect them', async () => {
    await remove('jira')
    expect(await statuses([jiraCredentialId])).toEqual({ [jiraCredentialId]: 'active' })
  })

  it("disconnects everyone's accounts for the source and no other, and records it", async () => {
    await db
      .update(credential)
      .set({ managedOauthStatus: 'needs_reauth' })
      .where(eq(credential.id, otherCredentialId))
    await remove('gmail', true)

    expect(await statuses([...gmailIds, jiraCredentialId])).toEqual({
      [credentialId]: 'revoked',
      [secondCredentialId]: 'revoked',
      [otherCredentialId]: 'revoked',
      [jiraCredentialId]: 'active',
    })
    expect(await people('gmail')).toBe(0)
    await expect
      .poll(() =>
        db
          .select({ metadata: auditLog.metadata })
          .from(auditLog)
          .where(and(eq(auditLog.actorId, adminId), eq(auditLog.action, 'credential.updated')))
      )
      .toEqual([
        {
          metadata: expect.objectContaining({
            connectorType: 'gmail',
            people: 2,
            credentialIds: expect.arrayContaining(gmailIds),
          }),
        },
      ])
  })

  it('disconnects accounts connected through an MCP server', async () => {
    const { mcpServer } = await createManagedMcpConnector({
      organizationId,
      credentialGroupId: groupId,
      userId: adminId,
      input: { connectorId: 'hubspot' },
    })
    const [server] = await db
      .select({ version: mcpServers.oauthConfigVersion })
      .from(mcpServers)
      .where(eq(mcpServers.id, mcpServer.id))
    const id = `mcp-cg-${generateId()}`
    await db.insert(credential).values({
      id,
      organizationId,
      type: 'managed_mcp',
      displayName: 'HubSpot fixture',
      grantedAt: new Date(),
      mcpTools: [],
      credentialGroupEnrollmentId: enrollmentId,
      mcpServerId: mcpServer.id,
      mcpOauthConfigVersion: server.version,
      managedOauthStatus: 'active',
      encryptedOauthTokenSet: 'fixture',
    })
    expect(await people('hubspot')).toBe(1)
    expect(await people('notion')).toBe(0)

    await remove('notion', true)
    expect(await statuses([id])).toEqual({ [id]: 'active' })
    await remove('hubspot', true)
    expect(await statuses([id])).toEqual({ [id]: 'revoked' })
  })

  it("deletes members' saved accounts, but not a shared connection or another organization's", async () => {
    const jama = await savedAccount('jama-service-account', memberId, organizationId)
    const elsewhere = await savedAccount('jama-service-account', memberId, otherOrganizationId)
    const shared = await savedAccount('coda-service-account', adminId, organizationId)
    expect(await people('jama')).toBe(1)
    expect(await people('coda')).toBe(0)

    await remove('jama', true)
    await remove('coda', true)

    expect(await exists(jama)).toBe(false)
    expect(await exists(elsewhere)).toBe(true)
    expect(await exists(shared)).toBe(true)
    await expect
      .poll(() =>
        db
          .select({ metadata: auditLog.metadata })
          .from(auditLog)
          .where(and(eq(auditLog.actorId, adminId), eq(auditLog.action, 'credential.deleted')))
      )
      .toEqual([{ metadata: expect.objectContaining({ credentialIds: [jama] }) }])
  })

  it('includes Docs and Sheets accounts, which Search uses for Google Drive', async () => {
    const drive = [driveCredentialId, docsCredentialId, sheetsCredentialId]
    expect(await people('google_drive')).toBe(1)
    await remove('google_drive', true)
    expect(await statuses(drive)).toEqual(Object.fromEntries(drive.map((id) => [id, 'revoked'])))
  })

  it('disconnects an account that is being connected while the source is removed', async () => {
    await db
      .update(credential)
      .set({ managedOauthStatus: 'revoked', revokedAt: new Date() })
      .where(eq(credential.id, otherCredentialId))
    const locked = createDeferred<number>()
    const finish = createDeferred<void>()
    const connecting = db.transaction(async (tx) => {
      await tx
        .select({ id: credentialGroup.id })
        .from(credentialGroup)
        .where(eq(credentialGroup.id, groupId))
        .for('update')
      await tx
        .update(credential)
        .set({ managedOauthStatus: 'active', revokedAt: null })
        .where(eq(credential.id, otherCredentialId))
      const [{ pid }] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
      locked.resolve(pid)
      await finish.promise
    })
    const pid = await locked.promise
    const removing = remove('gmail', true)
    try {
      await expect
        .poll(async () => {
          const [{ waiting }] = await db.execute<{ waiting: boolean }>(
            sql`select exists (select 1 from pg_stat_activity where ${pid}::int = any(pg_blocking_pids(pid))) as waiting`
          )
          return waiting
        })
        .toBe(true)
    } finally {
      finish.resolve()
      await Promise.all([connecting, removing])
    }
    expect(await statuses([otherCredentialId])).toEqual({ [otherCredentialId]: 'revoked' })
  })

  it('refuses an admin whose permissions withhold managing integrations', async () => {
    await db.insert(permissionGroup).values({
      id: generateId(),
      organizationId,
      name: 'Everyone',
      createdBy: adminId,
      isDefault: true,
      config: { hideIntegrationsTab: true },
    })
    await expect(
      readSearchIntegrationAccounts.execute({
        principal: admin,
        input: { organizationId, connectorType: 'gmail', owners: 'everyone' },
      })
    ).resolves.toEqual({ people: 2, canDisconnect: false })
    await expect(remove('gmail', true)).rejects.toMatchObject({ code: 'forbidden' })
    expect(await people('gmail')).toBe(2)
  })

  it('refuses members, and refuses to disconnect accounts for a source that stays on', async () => {
    await expect(
      readSearchIntegrationAccounts.execute({
        principal: memberSession,
        input: { organizationId, connectorType: 'gmail', owners: 'everyone' },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      approveSearchIntegration.execute({
        principal: admin,
        input: { organizationId, connectorType: 'jira', approved: true, disconnectAccounts: true },
      })
    ).rejects.toMatchObject({ code: 'validation' })
    expect(await statuses([jiraCredentialId])).toEqual({ [jiraCredentialId]: 'active' })
  })
})
