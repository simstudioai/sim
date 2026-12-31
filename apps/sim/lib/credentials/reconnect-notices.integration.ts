import { mkdir, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { db } from '@sim/db'
import {
  account,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  mcpServers,
  member,
  organization,
  outboxEvent,
  permissions,
  user,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { generateId } from '@sim/utils/id'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = 'reconnect-notice-client'
  process.env.GOOGLE_CLIENT_SECRET = 'reconnect-notice-secret'
})

/** The mail transport is faked: a notice is judged by what would have been sent, and to whom. */
const mail = vi.hoisted(() => ({
  sent: [] as Array<{ to: string; html: string }>,
  failWith: null as string | null,
}))

vi.mock('@/lib/messaging/email/mailer', () => ({
  sendEmail: async (input: { to: string; html: string }) => {
    if (mail.failWith) return { success: false, message: mail.failWith }
    mail.sent.push({ to: input.to, html: input.html })
    return { success: true, message: 'sent' }
  },
}))

const gates = vi.hoisted(() => ({ memberSearch: true, integrationsHidden: false }))

vi.mock('@/lib/knowledge/access/availability', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/knowledge/access/availability')>()),
  isKnowledgeMemberAccessAvailable: async () => gates.memberSearch,
}))

vi.mock('@/lib/permission-groups/capability-assertions', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/permission-groups/capability-assertions')>()),
  isOrganizationCapabilityWithheld: async () => gates.integrationsHidden,
  isWorkspaceCapabilityWithheld: async () => gates.integrationsHidden,
}))

vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => true,
}))

vi.mock('@/components/emails', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/components/emails')>()),
  renderConnectionNeedsReconnectEmail: async (input: { reconnectLink: string }) =>
    input.reconnectLink,
}))

import { closeRedisConnection, getRedisClient } from '@/lib/core/config/redis'
import { processOutboxEventById } from '@/lib/core/outbox/service'
import { getBaseUrl } from '@/lib/core/utils/urls'
import { CONNECTION_RECONNECT_NOTICE_EVENT } from '@/lib/credentials/reconnect-notice-event'
import { enqueueConnectionReconnectNotices } from '@/lib/credentials/reconnect-notice-queue'
import { connectionReconnectNoticeOutboxHandlers } from '@/lib/credentials/reconnect-notices'
import { CredentialRevokedError } from '@/lib/oauth/credential-revoked'
import { clearRecordedRevocation, refreshTokenIfNeeded } from '@/lib/oauth/credential-service'
import { getOAuthRefreshCoordinationIdentity } from '@/lib/oauth/refresh-coordination'

const ownerId = generateId()
const ownerEmail = `${ownerId}@reconnect-notice.test`
const workspaceId = generateId()
const organizationId = generateId()
const groupId = generateId()
const publicId = generateId()
const enrollmentId = generateId()
const accountId = generateId()
const credentialId = generateId()
const managedCredentialId = generateId()
const mcpServerId = generateId()
const otherOwnerId = generateId()
const formerWorkspaceId = generateId()
const formerCredentialId = generateId()
const mcpCredentialId = `mcp-cg-${generateId()}`
const PROVIDER_ID = 'google-drive'
const TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token'
const DAY_MS = 24 * 60 * 60 * 1000
const DRIVE_OPTION = {
  id: 'option-drive',
  provider: 'google-drive' as const,
  label: 'Google Drive',
  authorizationAppId: 'google:reconnect-notice',
  requiredScopes: ['https://www.googleapis.com/auth/drive.readonly'],
  scopeVersion: 1,
  required: false,
  status: 'active' as const,
}
const checks: { name: string; status: string; durationMs: number }[] = []
let testStartedAt = 0

const REVOKED = { status: 400, body: { error: 'invalid_grant', error_description: 'revoked' } }

async function expireRedisFlags() {
  await getRedisClient().del(`oauth:dead:${getOAuthRefreshCoordinationIdentity(accountId)}`)
}

/**
 * Every reconnect notice event still waiting, delivered the way the outbox worker would. Each run
 * must end as `expected`, so a handler that fails before its eligibility checks can't pass a test
 * that expects no email.
 */
async function deliverPendingNotices(expected: 'completed' | 'pending' = 'completed') {
  const events = await db
    .select({ id: outboxEvent.id })
    .from(outboxEvent)
    .where(
      and(
        eq(outboxEvent.eventType, CONNECTION_RECONNECT_NOTICE_EVENT),
        eq(outboxEvent.status, 'pending')
      )
    )
  for (const event of events) {
    expect(await processOutboxEventById(event.id, connectionReconnectNoticeOutboxHandlers)).toBe(
      expected
    )
  }
  return events.length
}

async function revokePersonalAccount() {
  const [row] = await db.select().from(account).where(eq(account.id, accountId))
  if (!row) throw new Error('Missing fixture account')
  await expect(refreshTokenIfNeeded('reconnect-notice', row, accountId)).rejects.toBeInstanceOf(
    CredentialRevokedError
  )
}

async function breakManagedGrant() {
  await db
    .update(credential)
    .set({ managedOauthStatus: 'needs_reauth' })
    .where(eq(credential.id, managedCredentialId))
  await enqueueConnectionReconnectNotices(db, {
    kind: 'managed',
    ids: [managedCredentialId],
  })
}

async function managedMarker() {
  const [row] = await db
    .select({ notifiedAt: credential.reauthNotifiedAt })
    .from(credential)
    .where(eq(credential.id, managedCredentialId))
  return row?.notifiedAt ?? null
}

beforeAll(async () => {
  await db.insert(user).values({
    id: ownerId,
    name: 'Reconnect fixture',
    email: ownerEmail,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await db.insert(user).values({
    id: otherOwnerId,
    name: 'Other workspace owner',
    email: `${otherOwnerId}@reconnect-notice.test`,
    emailVerified: true,
    createdAt: new Date(),
    updatedAt: new Date(),
  })
  await insertWorkspaceFixture(db, {
    id: formerWorkspaceId,
    name: 'Workspace the owner left',
    ownerId: otherOwnerId,
    billedAccountUserId: otherOwnerId,
  })
  await db.insert(organization).values({
    id: organizationId,
    name: 'Reconnect fixture',
    slug: organizationId,
    createdAt: new Date(),
  })
  await insertWorkspaceFixture(db, {
    id: workspaceId,
    name: 'Reconnect fixture',
    ownerId,
    billedAccountUserId: ownerId,
  })
  await db.insert(permissions).values({
    id: generateId(),
    userId: ownerId,
    entityType: 'workspace',
    entityId: workspaceId,
    permissionType: 'admin',
  })
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId,
    name: 'Connected accounts',
    options: [DRIVE_OPTION],
  })
  await db.insert(credentialGroupEnrollment).values({
    id: enrollmentId,
    credentialGroupId: groupId,
    userId: ownerId,
    email: ownerEmail,
    status: 'completed',
    invitationExpiresAt: new Date(Date.now() + DAY_MS),
    invitedAt: new Date(),
  })
  await db.insert(mcpServers).values({
    id: mcpServerId,
    organizationId,
    credentialGroupId: groupId,
    managedConnectorId: 'notion',
    name: 'Notion',
    transport: 'streamable-http',
    url: 'https://mcp.notion.test/mcp',
    authType: 'oauth',
  })
  vi.stubGlobal('fetch', async (input: string | URL | Request) => {
    const target = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (target.href !== TOKEN_ENDPOINT) throw new Error('Unexpected provider target')
    return new Response(JSON.stringify(REVOKED.body), {
      status: REVOKED.status,
      headers: { 'content-type': 'application/json' },
    })
  })
})

beforeEach(async () => {
  testStartedAt = Date.now()
  mail.sent = []
  mail.failWith = null
  gates.memberSearch = true
  gates.integrationsHidden = false
  await expireRedisFlags()
  await db.delete(outboxEvent).where(eq(outboxEvent.eventType, CONNECTION_RECONNECT_NOTICE_EVENT))
  await db
    .delete(credential)
    .where(
      inArray(credential.id, [
        credentialId,
        managedCredentialId,
        mcpCredentialId,
        formerCredentialId,
      ])
    )
  await db.delete(account).where(eq(account.userId, ownerId))
  await db.insert(account).values({
    id: accountId,
    userId: ownerId,
    providerId: PROVIDER_ID,
    accountId: `google-subject-${accountId}`,
    accessToken: 'expired-access',
    refreshToken: 'issued-refresh',
    accessTokenExpiresAt: new Date(Date.now() - 60_000),
    scope: 'https://www.googleapis.com/auth/drive',
    createdAt: new Date(),
    updatedAt: new Date(Date.now() - 60_000),
  })
  await db.insert(credential).values({
    id: credentialId,
    type: 'oauth',
    workspaceId,
    accountId,
    providerId: PROVIDER_ID,
    displayName: 'My Drive',
    createdBy: ownerId,
  })
  await db.insert(credential).values({
    id: managedCredentialId,
    type: 'managed_oauth',
    organizationId,
    providerId: PROVIDER_ID,
    displayName: 'owner@drive.test',
    authorizationAppId: DRIVE_OPTION.authorizationAppId,
    credentialGroupEnrollmentId: enrollmentId,
    credentialGroupOptionId: DRIVE_OPTION.id,
    managedOauthScopeVersion: 1,
    providerSubjectId: `subject-${managedCredentialId}`,
    managedOauthStatus: 'active',
    grantedScopes: DRIVE_OPTION.requiredScopes,
    encryptedOauthTokenSet: 'fixture-token-set',
    grantedAt: new Date(Date.now() - DAY_MS),
    createdBy: ownerId,
  })
  await db
    .update(credentialGroup)
    .set({ options: [DRIVE_OPTION], status: 'active' })
    .where(eq(credentialGroup.id, groupId))
  await db.delete(permissions).where(eq(permissions.entityId, formerWorkspaceId))
  await db.delete(member).where(eq(member.userId, ownerId))
  await db.insert(member).values({
    id: generateId(),
    organizationId,
    userId: ownerId,
    role: 'member',
    createdAt: new Date(),
  })
})

afterEach((context) => {
  checks.push({
    name: context.task.name,
    status: context.task.result?.state ?? 'unknown',
    durationMs: Date.now() - testStartedAt,
  })
})

afterAll(async () => {
  vi.unstubAllGlobals()
  await expireRedisFlags()
  await db.delete(outboxEvent).where(eq(outboxEvent.eventType, CONNECTION_RECONNECT_NOTICE_EVENT))
  await db
    .delete(credential)
    .where(inArray(credential.id, [credentialId, managedCredentialId, mcpCredentialId]))
  await db.delete(mcpServers).where(eq(mcpServers.id, mcpServerId))
  await db.delete(member).where(eq(member.userId, ownerId))
  await db.delete(credentialGroup).where(eq(credentialGroup.id, groupId))
  await db.delete(credential).where(eq(credential.id, formerCredentialId))
  await deleteWorkspaceFixture(db, inArray(workspace.id, [workspaceId, formerWorkspaceId]))
  await db.delete(organization).where(eq(organization.id, organizationId))
  await db.delete(user).where(inArray(user.id, [ownerId, otherOwnerId]))
  await closeRedisConnection()
  const reportPath =
    process.env.RECONNECT_NOTICES_REPORT_PATH ?? 'test-results/reconnect-notices.json'
  await mkdir(dirname(reportPath), { recursive: true })
  await writeFile(reportPath, JSON.stringify({ checks }, null, 2))
})

describe('reconnect emails for personal accounts', () => {
  it('emails the owner once, linking the saved credential, when the provider revokes it', async () => {
    await revokePersonalAccount()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([
      {
        to: ownerEmail,
        html: expect.stringContaining(
          `/workspace/${workspaceId}/integrations/connected/${credentialId}`
        ),
      },
    ])
  })

  it('does not email again when the same revocation is re-probed', async () => {
    await revokePersonalAccount()
    await deliverPendingNotices()
    await db
      .update(account)
      .set({ refreshRevokedAt: new Date(Date.now() - DAY_MS - 60_000) })
      .where(eq(account.id, accountId))
    await expireRedisFlags()

    await revokePersonalAccount()
    await deliverPendingNotices()

    expect(mail.sent).toHaveLength(1)
  })

  it('emails again when the account breaks after its owner reconnected', async () => {
    await revokePersonalAccount()
    await deliverPendingNotices()
    await clearRecordedRevocation(accountId)
    await expireRedisFlags()

    await revokePersonalAccount()
    await deliverPendingNotices()

    expect(mail.sent).toHaveLength(2)
  })

  it('links a credential the owner can still reconnect, skipping a newer one they cannot', async () => {
    await db.insert(permissions).values({
      id: generateId(),
      userId: ownerId,
      entityType: 'workspace',
      entityId: formerWorkspaceId,
      permissionType: 'read',
    })
    await db.insert(credential).values({
      id: formerCredentialId,
      type: 'oauth',
      workspaceId: formerWorkspaceId,
      accountId,
      providerId: PROVIDER_ID,
      displayName: 'Left behind',
      createdBy: ownerId,
      updatedAt: new Date(Date.now() + 60_000),
    })

    await revokePersonalAccount()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([
      {
        to: ownerEmail,
        html: expect.stringContaining(
          `/workspace/${workspaceId}/integrations/connected/${credentialId}`
        ),
      },
    ])
  })

  it('emails nobody whose workspace withholds Integrations from them', async () => {
    gates.integrationsHidden = true

    await revokePersonalAccount()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([])
  })

  it('emails nobody for an account only an organization connection uses', async () => {
    await db
      .update(credential)
      .set({ workspaceId: null, organizationId })
      .where(eq(credential.id, credentialId))

    await revokePersonalAccount()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([])
  })

  it('emails nobody for a sign-in account no credential uses, and queues nothing on re-probe', async () => {
    await db.delete(credential).where(eq(credential.id, credentialId))

    await revokePersonalAccount()
    await deliverPendingNotices()
    await db
      .update(account)
      .set({ refreshRevokedAt: new Date(Date.now() - DAY_MS - 60_000) })
      .where(eq(account.id, accountId))
    await expireRedisFlags()
    await revokePersonalAccount()

    expect(mail.sent).toEqual([])
    expect(await deliverPendingNotices()).toBe(0)
  })
})

describe('reconnect emails for managed grants', () => {
  it('emails the owner once, linking Integrations, however often it is queued', async () => {
    await breakManagedGrant()
    await breakManagedGrant()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([
      {
        to: ownerEmail,
        html: `${getBaseUrl()}/o/${organizationId}/integrations`,
      },
    ])
  })

  it('emails nobody, and leaves the grant unclaimed, while Integrations is withheld', async () => {
    gates.integrationsHidden = true

    await breakManagedGrant()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([])
    expect(await managedMarker()).toBeNull()
  })

  it('links the connect page where the organization has no Integrations page', async () => {
    gates.memberSearch = false

    await breakManagedGrant()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([
      {
        to: ownerEmail,
        html: `${getBaseUrl()}/credential-groups/${publicId}/connect?provider=${PROVIDER_ID}&optionId=${DRIVE_OPTION.id}`,
      },
    ])
  })

  it('emails nobody, and leaves the grant unclaimed, once the owner left the organization', async () => {
    await db.delete(member).where(eq(member.userId, ownerId))

    await breakManagedGrant()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([])
    expect(await managedMarker()).toBeNull()
  })

  it('emails again when the grant breaks after a reconnect', async () => {
    await breakManagedGrant()
    await deliverPendingNotices()
    await db
      .update(credential)
      .set({ managedOauthStatus: 'active', grantedAt: new Date(Date.now() + 1000) })
      .where(eq(credential.id, managedCredentialId))

    await breakManagedGrant()
    await deliverPendingNotices()

    expect(mail.sent).toHaveLength(2)
  })

  it('emails nobody, and leaves the grant unclaimed, while the option cannot be connected', async () => {
    await db
      .update(credentialGroup)
      .set({ options: [{ ...DRIVE_OPTION, status: 'disabled' }] })
      .where(eq(credentialGroup.id, groupId))

    await breakManagedGrant()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([])
    expect(await managedMarker()).toBeNull()
  })

  it('gives the claim back when the email fails, so the retry sends it', async () => {
    mail.failWith = 'mail provider down'
    await breakManagedGrant()
    await deliverPendingNotices('pending')
    expect(await managedMarker()).toBeNull()

    mail.failWith = null
    await db
      .update(outboxEvent)
      .set({ availableAt: new Date(Date.now() - 1000) })
      .where(eq(outboxEvent.eventType, CONNECTION_RECONNECT_NOTICE_EVENT))
    await deliverPendingNotices()

    expect(mail.sent).toHaveLength(1)
    expect(await managedMarker()).toBeInstanceOf(Date)
  })

  it('emails the owner of a broken organization MCP connection, linking Integrations', async () => {
    await db.insert(credential).values({
      id: mcpCredentialId,
      type: 'managed_mcp',
      organizationId,
      displayName: 'Notion workspace',
      credentialGroupEnrollmentId: enrollmentId,
      mcpServerId,
      managedOauthStatus: 'needs_reauth',
      grantedAt: new Date(Date.now() - DAY_MS),
    })
    await enqueueConnectionReconnectNotices(db, { kind: 'managed', ids: [mcpCredentialId] })
    await deliverPendingNotices()

    expect(mail.sent).toEqual([
      { to: ownerEmail, html: expect.stringContaining(`/o/${organizationId}/integrations`) },
    ])
  })

  it('emails nobody for a grant that was revoked', async () => {
    await db
      .update(credential)
      .set({ revokedAt: new Date() })
      .where(eq(credential.id, managedCredentialId))

    await breakManagedGrant()
    await deliverPendingNotices()

    expect(mail.sent).toEqual([])
  })
})
