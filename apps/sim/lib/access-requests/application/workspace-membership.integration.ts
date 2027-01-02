import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import type { OrganizationApiKeyScope } from '@sim/db/organization-api-key-scopes'
import {
  accessGrant,
  accessGrantMember,
  accessGrantScope,
  apiKey,
  auditLog,
  invitation,
  invitationWorkspaceGrant,
  member,
  organization,
  organizationAccessRequestSettings,
  organizationApiKey,
  organizationWebhookEndpoint,
  organizationWebhookEvent,
  outboxEvent,
  permissionAccessRequest,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  scimConnection,
  scimGroupMapping,
  scimUser,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { generateId, generateShortId } from '@sim/utils/id'
import { and, eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { insertAccessGrantMembers, insertAccessGrantRecord } from '@/lib/access-grants/repository'
import {
  cancelAccessRequest,
  createAccessRequest,
  listOrganizationAccessRequests,
} from '@/lib/access-requests/application/requests'
import {
  previewAccessRequest,
  resolveAccessRequest,
} from '@/lib/access-requests/application/review'
import { expirePendingAccessRequests } from '@/lib/access-requests/expiry'
import { decidePendingAccessRequest } from '@/lib/access-requests/filing'
import { PERMISSION_ACCESS_REQUEST_DECIDED_EVENT } from '@/lib/access-requests/notification-events'
import { ADMIN_INVITATION_OPERATION_EVENT_TYPE } from '@/lib/admin/invitation-operation-event'
import { hashApiKey } from '@/lib/api-key/crypto'
import { inviteEnterprisePeople } from '@/lib/billing/enterprise-provisioning'
import {
  removeUserFromOrganization,
  transferUserBetweenOrganizations,
} from '@/lib/billing/organizations/membership'
import { resendInvitation } from '@/lib/invitations/application/manage-invitation'
import {
  sendInvitationBatch,
  sendWorkspaceInvitationBatch,
} from '@/lib/invitations/application/send-invitation-batch'
import { acceptInvitation, revokeInvitationAsAdmin, updateInvitation } from '@/lib/invitations/core'
import { createCopilotChatPrincipal } from '@/lib/mothership/auth/application-delegation'
import { readUserPermissionConfig } from '@/lib/permission-groups/application/read-user-config'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { setWorkspaceMember } from '@/lib/workspaces/application/set-member'
import { archiveWorkspace } from '@/lib/workspaces/lifecycle'
import { detachOrganizationWorkspaces } from '@/lib/workspaces/organization-workspaces'
import { updateWorkspacePermissionRecords } from '@/lib/workspaces/permissions/management-store'
import { removeWorkspaceMemberRecord } from '@/lib/workspaces/permissions/member-removal-store'
import { POST as resolveRoute } from '@/app/api/v2/organizations/[organizationId]/access-requests/[requestId]/resolve/route'
import { POST as inviteRoute } from '@/app/api/v2/workspaces/[workspaceId]/invitations/route'
import { addGroupMembers, insertScimGroup } from '@/ee/scim/lib/repository/groups'

const { sendEmail, readInvitationApproval } = vi.hoisted(() => ({
  sendEmail: vi.fn(),
  readInvitationApproval: vi.fn(),
}))

/** The approval read, real unless a test stages a change between selection and write. */
vi.mock('@/lib/access-requests/invitation-approval', async (importOriginal) => {
  const original =
    await importOriginal<typeof import('@/lib/access-requests/invitation-approval')>()
  readInvitationApproval.mockImplementation(original.readInvitationApproval)
  return { ...original, readInvitationApproval }
})

vi.mock('@sim/logger', async () => (await import('@sim/testing/mocks/logger.mock')).loggerMock)

/** Counts the invitation emails each test sends, delivering them as usual. */
vi.mock('@/lib/messaging/email/mailer', async (importOriginal) => {
  const mailer = await importOriginal<typeof import('@/lib/messaging/email/mailer')>()
  sendEmail.mockImplementation(mailer.sendEmail)
  return { ...mailer, sendEmail }
})

/** Self-hosted with Access Control on, so groups govern without a subscription. */
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isAccessControlEnabled: true,
  isScimEnabled: true,
}))

const USER_NAMES = [
  'orgOwner',
  'orgAdmin',
  'wsAdmin',
  'wsAdmin2',
  'target',
  'managed',
  'outsider',
] as const
type UserName = (typeof USER_NAMES)[number]
const ORG_MEMBERS: readonly UserName[] = USER_NAMES.filter((name) => name !== 'outsider')
const APPROVAL_CONFIG = {
  disableInvitations: true,
  invitationApproval: 'required',
  deniedAccessRequests: ['feature:disableInvitations'],
}

function newFixture() {
  return {
    orgId: generateId(),
    otherOrgId: generateId(),
    groupId: generateId(),
    openGroupId: generateId(),
    scimConnectionId: generateId(),
    workspaceIds: { main: generateId(), second: generateId(), member: generateId() },
    users: Object.fromEntries(USER_NAMES.map((name) => [name, generateId()])) as Record<
      UserName,
      string
    >,
    wsAdminKey: `sk-sim-fixture-${generateId()}`,
    reviewKey: `sk-sim-org-${generateShortId(24)}`,
    reviewKeyId: generateId(),
  }
}

let f = newFixture()

const emailOf = (name: UserName) => `${f.users[name]}@invite-approval.test`
const session = (name: UserName): SessionPrincipal => ({
  kind: 'session',
  userId: f.users[name],
  sessionId: `fixture-${f.users[name]}`,
})

async function seed() {
  const { users, workspaceIds } = f
  const now = new Date()
  await db.insert(user).values(
    USER_NAMES.map((name) => ({
      id: users[name],
      name: `Fixture ${name}`,
      email: emailOf(name),
      normalizedEmail: emailOf(name),
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
  await db
    .insert(userStats)
    .values(Object.values(users).map((id) => ({ id: generateId(), userId: id })))
  await db.insert(organization).values([
    { id: f.orgId, name: 'Approval fixture', slug: `approval-${f.orgId}`, createdAt: now },
    { id: f.otherOrgId, name: 'Other fixture', slug: `approval-${f.otherOrgId}`, createdAt: now },
  ])
  await db.insert(member).values(
    ORG_MEMBERS.map((name) => ({
      id: generateId(),
      userId: users[name],
      organizationId: f.orgId,
      role: name === 'orgOwner' ? 'owner' : name === 'orgAdmin' ? 'admin' : 'member',
    }))
  )
  await insertWorkspaceFixture(
    db,
    [workspaceIds.main, workspaceIds.second].map((id) => ({
      id,
      name: id === workspaceIds.main ? 'Main' : 'Second',
      ownerId: users.orgOwner,
      billedAccountUserId: users.orgOwner,
      organizationId: f.orgId,
      workspaceMode: 'organization' as const,
      allowPersonalApiKeys: true,
    }))
  )
  const grant = (name: UserName, scope: string) => ({
    id: generateId(),
    userId: users[name],
    entityType: 'workspace',
    entityId: scope,
    permissionType: 'admin' as const,
  })
  await db
    .insert(permissions)
    .values([
      grant('wsAdmin', workspaceIds.main),
      grant('wsAdmin', workspaceIds.second),
      grant('wsAdmin2', workspaceIds.main),
    ])
  await db.insert(permissionGroup).values({
    id: f.groupId,
    organizationId: f.orgId,
    name: 'Everyone',
    config: APPROVAL_CONFIG,
    createdBy: users.orgOwner,
    isDefault: true,
  })
  await db.insert(apiKey).values({
    id: generateId(),
    userId: users.wsAdmin,
    name: 'Approval fixture',
    key: f.wsAdminKey,
    keyHash: hashApiKey(f.wsAdminKey),
    type: 'personal',
  })
  await db.insert(organizationApiKey).values({
    id: f.reviewKeyId,
    organizationId: f.orgId,
    name: 'Review bot',
    keyHash: hashApiKey(f.reviewKey),
    displayKey: 'sk-sim-org-...fixt',
    scopes: ['access-requests:review'] satisfies OrganizationApiKeyScope[],
  })
}

async function cleanup() {
  const userIds = Object.values(f.users)
  const workspaceIds = Object.values(f.workspaceIds)
  const organizationIds = [f.orgId, f.otherOrgId]
  await db.delete(auditLog).where(inArray(auditLog.workspaceId, workspaceIds))
  await db
    .delete(organizationWebhookEvent)
    .where(inArray(organizationWebhookEvent.organizationId, organizationIds))
  await db
    .delete(permissionAccessRequest)
    .where(inArray(permissionAccessRequest.organizationId, organizationIds))
  await db.delete(invitation).where(inArray(invitation.organizationId, organizationIds))
  await db.delete(apiKey).where(inArray(apiKey.userId, userIds))
  await db
    .delete(organizationApiKey)
    .where(inArray(organizationApiKey.organizationId, organizationIds))
  await db
    .delete(permissions)
    .where(
      and(eq(permissions.entityType, 'workspace'), inArray(permissions.entityId, workspaceIds))
    )
  await db.delete(permissionGroup).where(inArray(permissionGroup.organizationId, organizationIds))
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  await db.delete(scimConnection).where(eq(scimConnection.id, f.scimConnectionId))
  await db
    .delete(organizationAccessRequestSettings)
    .where(inArray(organizationAccessRequestSettings.organizationId, organizationIds))
  await db.delete(member).where(inArray(member.organizationId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db.delete(userStats).where(inArray(userStats.userId, userIds))
  await db.delete(user).where(inArray(user.id, userIds))
}

function invite(
  inviter: UserName,
  invitees: UserName[] | string[],
  options: { workspaceIds?: string[]; permission?: 'admin' | 'write' | 'read' } = {}
) {
  return sendInvitationBatch.execute({
    principal: session(inviter),
    input: {
      workspaceIds: options.workspaceIds ?? [f.workspaceIds.main],
      emails: invitees.map((name) =>
        (USER_NAMES as readonly string[]).includes(name) ? emailOf(name as UserName) : name
      ),
      permission: options.permission ?? 'write',
    },
  })
}

/** Invites as a Chat turn standing in for the organization admin, who is not the one acting. */
function inviteAsStandIn(invitee: UserName) {
  return sendWorkspaceInvitationBatch.execute({
    principal: createCopilotChatPrincipal(
      {
        userId: f.users.orgAdmin,
        userIsActing: false,
        workspaceId: f.workspaceIds.main,
        chatId: generateId(),
      },
      'sim:settings'
    ),
    input: {
      workspaceIds: [f.workspaceIds.main],
      emails: [emailOf(invitee)],
      permission: 'write',
    },
  })
}

/** Accepts the pending invitation sent to `name`. */
async function acceptAs(name: UserName) {
  const [sent] = await db
    .select({ id: invitation.id, token: invitation.token })
    .from(invitation)
    .where(and(eq(invitation.email, emailOf(name)), eq(invitation.status, 'pending')))
  if (!sent) throw new Error(`No pending invitation for ${name}`)
  return acceptInvitation({
    userId: f.users[name],
    userEmail: emailOf(name),
    invitationId: sent.id,
    token: sent.token,
  })
}

/** Runs a durable enterprise invitation job for `owner`, as Sim admin provisioning queues one. */
async function provision(owner: UserName, invitee: UserName) {
  const operation = {
    organizationId: f.orgId,
    ownerUserId: f.users[owner],
    role: 'member' as const,
    permission: 'write' as const,
  }
  const operationId = generateId()
  await db.insert(outboxEvent).values({
    id: operationId,
    eventType: ADMIN_INVITATION_OPERATION_EVENT_TYPE,
    status: 'completed',
    payload: {
      request: {
        ...operation,
        emails: [emailOf(invitee)],
        workspaceIds: [f.workspaceIds.main],
        actor: { id: null, name: 'Platform admin', email: null },
      },
    },
  })
  try {
    return await inviteEnterprisePeople(
      {
        ...operation,
        source: 'admin',
        provisioningOperationId: operationId,
        email: emailOf(invitee),
        sequence: 0,
      },
      {
        eventId: generateId(),
        eventType: 'fixture',
        attempts: 0,
        maxAttempts: 1,
        signal: new AbortController().signal,
        checkpointPayload: async () => {},
      }
    )
  } finally {
    await db.delete(outboxEvent).where(eq(outboxEvent.id, operationId))
  }
}

async function inviteViaV2(invitees: UserName[]) {
  const request = new NextRequest(
    `http://localhost/api/v2/workspaces/${f.workspaceIds.main}/invitations`,
    {
      method: 'POST',
      headers: new Headers({
        'x-forwarded-for': '127.0.0.1',
        'X-API-Key': f.wsAdminKey,
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify({ emails: invitees.map(emailOf), permission: 'write' }),
    }
  )
  const response = await inviteRoute(request, {
    params: Promise.resolve({ workspaceId: f.workspaceIds.main }),
  })
  return { status: response.status, body: await response.json() }
}

async function resolveWithKey(requestId: string, decision: Record<string, unknown>) {
  const request = new NextRequest(
    `http://localhost/api/v2/organizations/${f.orgId}/access-requests/${requestId}/resolve`,
    {
      method: 'POST',
      headers: new Headers({
        'x-forwarded-for': '127.0.0.1',
        'X-API-Key': f.reviewKey,
        'Content-Type': 'application/json',
      }),
      body: JSON.stringify(decision),
    }
  )
  const response = await resolveRoute(request, {
    params: Promise.resolve({ organizationId: f.orgId, requestId }),
  })
  return { status: response.status, body: await response.json() }
}

function preview(requestId: string, reviewer: UserName = 'orgAdmin') {
  return previewAccessRequest.execute({
    principal: session(reviewer),
    input: { organizationId: f.orgId, requestId },
  })
}

function resolve(
  requestId: string,
  decision:
    | { action: 'apply'; expectedFingerprint: string; permission?: 'admin' | 'write' | 'read' }
    | { action: 'decline'; reason: string },
  reviewer: UserName = 'orgAdmin'
) {
  return resolveAccessRequest.execute({
    principal: session(reviewer),
    input: { organizationId: f.orgId, requestId, decision },
  })
}

async function requestsFor(name: UserName) {
  return db
    .select()
    .from(permissionAccessRequest)
    .where(
      and(
        eq(permissionAccessRequest.organizationId, f.orgId),
        eq(permissionAccessRequest.requesterId, f.users[name])
      )
    )
}

async function roleOf(name: UserName, scope = f.workspaceIds.main) {
  const [row] = await db
    .select({ role: permissions.permissionType })
    .from(permissions)
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, scope),
        eq(permissions.userId, f.users[name])
      )
    )
  return row?.role ?? null
}

async function decidedEvents(requestId: string) {
  const rows = await db
    .select({ payload: outboxEvent.payload })
    .from(outboxEvent)
    .where(eq(outboxEvent.eventType, PERMISSION_ACCESS_REQUEST_DECIDED_EVENT))
  return rows.filter((row) => (row.payload as { requestId?: string }).requestId === requestId)
}

/** Subscribes an endpoint to the access request events, so emitting them records them. */
async function subscribeToAccessRequestEvents() {
  await db.insert(organizationWebhookEndpoint).values({
    id: generateId(),
    organizationId: f.orgId,
    url: 'https://hooks.example.test/sim',
    eventTypes: ['access_request.created', 'access_request.resolved'],
    encryptedSecret: 'not-read-by-these-tests',
  })
}

async function accessRequestEvents(type: 'access_request.created' | 'access_request.resolved') {
  const rows = await db
    .select({ payload: organizationWebhookEvent.payload })
    .from(organizationWebhookEvent)
    .where(
      and(
        eq(organizationWebhookEvent.organizationId, f.orgId),
        eq(organizationWebhookEvent.type, type)
      )
    )
  return rows.map(
    ({ payload }) => (payload as { data: { accessRequest: Record<string, unknown> } }).data
  )
}

/** Asserts the request closed as satisfied, naming `granter` as its decider on the row and event. */
async function expectClosedBy(requestId: string, granter: UserName) {
  expect(await requestsFor('target')).toMatchObject([
    {
      id: requestId,
      status: 'closed',
      decisionReason: SATISFIED_REASON,
      decidedByKind: 'user',
      decidedBy: f.users[granter],
    },
  ])
  expect(await accessRequestEvents('access_request.resolved')).toEqual([
    {
      accessRequest: expect.objectContaining({
        id: requestId,
        status: 'closed',
        resolvedBy: { kind: 'user', id: f.users[granter] },
      }),
    },
  ])
}

async function setGroupConfig(config: Record<string, unknown>) {
  await db.update(permissionGroup).set({ config }).where(eq(permissionGroup.id, f.groupId))
}

/** Makes the directory own the target's access to the main workspace through a group mapping. */
async function mapTargetThroughDirectory() {
  await db.insert(scimConnection).values({
    id: f.scimConnectionId,
    organizationId: f.orgId,
    status: 'active',
    settings: { lockManualMembership: true },
  })
  const [managed] = await db
    .insert(scimUser)
    .values({
      id: generateId(),
      connectionId: f.scimConnectionId,
      userId: f.users.target,
      userName: emailOf('target'),
      orderKey: f.users.target,
      attributes: {
        userName: emailOf('target'),
        active: true,
        displayName: 'Managed target',
        name: { formatted: 'Managed target' },
        emails: [{ value: emailOf('target'), primary: true, type: 'work' }],
      },
    })
    .returning({ id: scimUser.id })
  const group = await insertScimGroup(db, {
    connectionId: f.scimConnectionId,
    displayName: 'Mapped group',
  })
  await db.insert(scimGroupMapping).values({
    id: generateId(),
    groupId: group.id,
    targetKind: 'workspace',
    workspaceId: f.workspaceIds.main,
    permissionType: 'read',
  })
  await addGroupMembers(db, { groupId: group.id, scimUserIds: [managed.id] })
}

async function fileForTarget() {
  const result = await invite('wsAdmin', ['target'])
  expect(result.requested).toHaveLength(1)
  return result.requested[0].requestId
}

/** Lets the main workspace's group keep approval while a second group leaves `second` open. */
async function openSecondWorkspace() {
  await db.insert(permissionGroup).values({
    id: f.openGroupId,
    organizationId: f.orgId,
    name: 'Open',
    config: {},
    createdBy: f.users.orgOwner,
  })
  await db.insert(permissionGroupWorkspace).values({
    id: generateId(),
    permissionGroupId: f.openGroupId,
    workspaceId: f.workspaceIds.second,
    organizationId: f.orgId,
  })
}

/** A pending workspace invitation, as one sent before the inviter's group required approval. */
async function insertPendingInvitation(
  inviter: UserName,
  email: string,
  grants: Array<{ workspaceId: string; permission: 'admin' | 'write' | 'read' }>
) {
  const id = generateId()
  const token = generateId()
  await db.insert(invitation).values({
    id,
    kind: 'workspace',
    email,
    inviterId: f.users[inviter],
    organizationId: f.orgId,
    membershipIntent: 'internal',
    role: 'member',
    status: 'pending',
    token,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000),
  })
  await db
    .insert(invitationWorkspaceGrant)
    .values(grants.map((grant) => ({ id: generateId(), invitationId: id, ...grant })))
  return { id, token }
}

async function grantedWorkspaceIds(invitationId: string) {
  const grants = await db
    .select({ workspaceId: invitationWorkspaceGrant.workspaceId })
    .from(invitationWorkspaceGrant)
    .where(eq(invitationWorkspaceGrant.invitationId, invitationId))
  return grants.map((grant) => grant.workspaceId)
}

async function grantRole(
  name: UserName,
  role: 'admin' | 'write' | 'read',
  scope = f.workspaceIds.main
) {
  await db.insert(permissions).values({
    id: generateId(),
    userId: f.users[name],
    entityType: 'workspace',
    entityId: scope,
    permissionType: role,
  })
}

/** Deadlocks PostgreSQL has broken in this database, the ones a retry hid included. */
async function deadlocks() {
  const [row] = await db.execute<{ deadlocks: number }>(
    sql`select deadlocks::int as deadlocks from pg_stat_database where datname = current_database()`
  )
  return row.deadlocks
}

async function blockedBy(pids: readonly number[]) {
  const rows = await db.execute<{ pid: number }>(sql`
    select pid from pg_stat_activity
    where datname = current_database()
      and pg_blocking_pids(pid) && ${sql.raw(`array[${pids.map(Number).join(',')}]::int[]`)}
  `)
  return rows.map((row) => row.pid)
}

/** The first backend waiting on `pid`, once there is one. */
async function waitForBlockedBy(pid: number): Promise<number> {
  return vi.waitFor(
    async () => {
      const [waiting] = await blockedBy([pid])
      if (waiting === undefined) throw new Error(`Nothing is waiting on backend ${pid}`)
      return waiting
    },
    { timeout: 5_000, interval: 25 }
  )
}

/** Holds the main workspace's row so writers queue behind it in the order a test starts them. */
async function holdWorkspaceRow() {
  const holding = createDeferred<number>()
  const released = createDeferred<void>()
  const holder = db.transaction(async (tx) => {
    const [backend] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
    await tx
      .select({ id: workspace.id })
      .from(workspace)
      .where(eq(workspace.id, f.workspaceIds.main))
      .for('update')
    holding.resolve(backend.pid)
    await released.promise
  })
  return {
    pid: await holding.promise,
    release: async () => {
      released.resolve()
      await holder
    },
  }
}

const SATISFIED_REASON = 'This access, or more, was granted another way.'

describe('workspace invitations that need approval, against PostgreSQL', () => {
  beforeEach(async () => {
    f = newFixture()
    await seed()
  })

  afterEach(cleanup)

  afterAll(async () => {
    await db.$client.end()
  })

  it('turns an invitation from the dialog into one pending request and no access', async () => {
    const result = await invite('wsAdmin', ['target'])

    expect(result).toMatchObject({
      success: true,
      successful: [],
      added: [],
      failed: [],
      requested: [{ email: emailOf('target'), workspaceId: f.workspaceIds.main }],
    })
    const [request] = await requestsFor('target')
    expect(request).toMatchObject({
      status: 'pending',
      workspaceId: f.workspaceIds.main,
      targetKey: 'workspace_membership:member',
      target: { kind: 'workspace_membership', id: 'member', permission: 'write' },
      filedByKind: 'user',
      filedByUserId: f.users.wsAdmin,
    })
    expect(request.expiresAt?.getTime()).toBeGreaterThan(Date.now() + 29 * 24 * 60 * 60 * 1000)
    expect(await roleOf('target')).toBeNull()
  })

  it('turns a v2 invitation into a pending request and no access', async () => {
    const response = await inviteViaV2(['target'])

    expect(response).toMatchObject({
      status: 200,
      body: { data: { requested: [{ email: emailOf('target'), alreadyPending: false }] } },
    })
    expect(await requestsFor('target')).toMatchObject([{ status: 'pending' }])
    expect(await roleOf('target')).toBeNull()
  })

  it('refuses someone outside the organization by address, with no invitation or request', async () => {
    const result = await invite('wsAdmin', ['outsider', 'stranger@invite-approval.test'])

    expect(result.failed).toEqual([
      {
        email: emailOf('outsider'),
        error: `${emailOf('outsider')} isn't in your organization yet. Ask an organization admin to invite them.`,
      },
      {
        email: 'stranger@invite-approval.test',
        error:
          "stranger@invite-approval.test isn't in your organization yet. Ask an organization admin to invite them.",
      },
    ])
    expect(await requestsFor('outsider')).toHaveLength(0)
    expect(
      await db.select().from(invitation).where(eq(invitation.organizationId, f.orgId))
    ).toHaveLength(0)
  })

  it('still refuses withheld invitations that need no approval', async () => {
    await setGroupConfig({ disableInvitations: true })

    await expect(invite('wsAdmin', ['target'])).rejects.toThrow(
      'not allowed based on your permission group'
    )
    expect(await requestsFor('target')).toHaveLength(0)
  })

  it('lets an organization admin add an existing member directly, without a request', async () => {
    const result = await invite('orgAdmin', ['target'])

    expect(result).toMatchObject({ added: [emailOf('target')], requested: [], failed: [] })
    expect(result.invitations).toMatchObject([
      {
        email: emailOf('target'),
        instantAdd: true,
        outcome: 'added',
        workspaceIds: [f.workspaceIds.main],
      },
    ])
    expect(await roleOf('target')).toBe('write')
    expect(await requestsFor('target')).toHaveLength(0)
  })

  it('files a request when a Chat turn that stands in for an organization admin adds a member', async () => {
    const standIn = await inviteAsStandIn('target')

    expect(standIn).toMatchObject({
      added: [],
      requested: [{ email: emailOf('target'), workspaceId: f.workspaceIds.main }],
    })
    expect(await roleOf('target')).toBeNull()
    expect(await requestsFor('target')).toMatchObject([{ status: 'pending' }])
  })

  it("holds a Chat stand-in's invitation to approval turned on before it is accepted", async () => {
    await setGroupConfig({})
    expect(await inviteAsStandIn('outsider')).toMatchObject({ requested: [] })
    await setGroupConfig(APPROVAL_CONFIG)

    expect(await acceptAs('outsider')).toMatchObject({
      success: true,
      acceptedWorkspaceIds: [],
      pendingApproval: [{ workspaceId: f.workspaceIds.main, requestId: expect.any(String) }],
    })
    expect(await roleOf('outsider')).toBeNull()
    expect(await requestsFor('outsider')).toMatchObject([
      { status: 'pending', filedByUserId: f.users.orgAdmin },
    ])
  })

  it("holds a workspace a Chat stand-in adds to an admin's own invitation to approval turned on later", async () => {
    await setGroupConfig({})
    await openSecondWorkspace()
    await invite('orgAdmin', ['outsider'], { workspaceIds: [f.workspaceIds.second] })
    await inviteAsStandIn('outsider')
    await setGroupConfig(APPROVAL_CONFIG)

    expect(await acceptAs('outsider')).toMatchObject({
      success: true,
      acceptedWorkspaceIds: [f.workspaceIds.second],
      pendingApproval: [{ workspaceId: f.workspaceIds.main, requestId: expect.any(String) }],
    })
    expect(await roleOf('outsider')).toBeNull()
  })

  it('answers an organization admin inviting someone who already has that access as unchanged', async () => {
    await grantRole('target', 'admin')

    const result = await invite('orgAdmin', ['target'])

    expect(result).toMatchObject({ success: true, added: [], failed: [], requested: [] })
    expect(result.invitations).toMatchObject([
      { email: emailOf('target'), instantAdd: true, outcome: 'unchanged', workspaceIds: [] },
    ])
    expect(await roleOf('target')).toBe('admin')
  })

  it('refuses a direct add once approval is turned off and the inviter stops being an admin mid-batch', async () => {
    await setGroupConfig({ disableInvitations: true })
    /** Selection still sees an approver; the write transaction reads the role and group as they are. */
    readInvitationApproval.mockResolvedValueOnce({
      organizationId: f.orgId,
      groupRequires: true,
      isApprover: true,
    })

    const result = await invite('wsAdmin', ['target'])

    expect(result).toMatchObject({
      added: [],
      requested: [],
      failed: [
        {
          email: emailOf('target'),
          error: "Sending invitations is not available under your organization's permission group",
        },
      ],
    })
    expect(await roleOf('target')).toBeNull()
  })

  it('refuses a direct add through the dialog once approval is turned on mid-batch', async () => {
    await setGroupConfig({ invitationApproval: 'required' })
    /** Selection still sees no approval; the write transaction reads the group as it now is. */
    readInvitationApproval.mockResolvedValueOnce({
      organizationId: f.orgId,
      groupRequires: false,
      isApprover: false,
    })

    const result = await invite('wsAdmin', ['target'])

    expect(result).toMatchObject({
      added: [],
      requested: [],
      failed: [
        {
          email: emailOf('target'),
          error:
            'Invitation approval for your permission group changed. Send the invitation again.',
        },
      ],
    })
    expect(await roleOf('target')).toBeNull()
  })

  it('stops a personal API key filing once the workspace stops allowing personal keys', async () => {
    readInvitationApproval.mockImplementationOnce(async () => {
      await db
        .update(workspace)
        .set({ allowPersonalApiKeys: false })
        .where(eq(workspace.id, f.workspaceIds.main))
      return { organizationId: f.orgId, groupRequires: true, isApprover: false }
    })

    const response = await inviteViaV2(['target'])

    expect(response.status).toBe(200)
    expect(response.body.data.requested).toEqual([])
    expect(response.body.data.failed).toHaveLength(1)
    expect(await requestsFor('target')).toHaveLength(0)
  })

  it('lets an organization admin invite someone outside the organization, without a request', async () => {
    const result = await invite('orgAdmin', ['outsider'])

    expect(result).toMatchObject({
      requested: [],
      added: [],
      successful: [emailOf('outsider')],
      failed: [],
    })
    expect(
      await db.select().from(invitation).where(eq(invitation.organizationId, f.orgId))
    ).toHaveLength(1)
  })

  it('sends an organization admin one invitation for an outsider across approval and other workspaces', async () => {
    await setGroupConfig({ invitationApproval: 'required' })
    await db.insert(permissionGroup).values({
      id: f.openGroupId,
      organizationId: f.orgId,
      name: 'Open',
      config: {},
      createdBy: f.users.orgOwner,
    })
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: f.openGroupId,
      workspaceId: f.workspaceIds.second,
      organizationId: f.orgId,
    })
    sendEmail.mockClear()

    const result = await invite('orgAdmin', ['outsider'], {
      workspaceIds: [f.workspaceIds.main, f.workspaceIds.second],
    })

    expect(result).toMatchObject({
      successful: [emailOf('outsider')],
      added: [],
      failed: [],
      requested: [],
    })
    expect(result.invitations).toHaveLength(1)
    const sent = await db
      .select({ id: invitation.id })
      .from(invitation)
      .where(eq(invitation.organizationId, f.orgId))
    expect(sent).toHaveLength(1)
    const grants = await db
      .select({ workspaceId: invitationWorkspaceGrant.workspaceId })
      .from(invitationWorkspaceGrant)
      .where(eq(invitationWorkspaceGrant.invitationId, sent[0].id))
    expect(grants.map((grant) => grant.workspaceId).sort()).toEqual(
      [f.workspaceIds.main, f.workspaceIds.second].sort()
    )
    expect(sendEmail).toHaveBeenCalledOnce()
  })

  it("refuses adding a workspace to a colleague's pending invitation that needs their approval there, until it is cancelled", async () => {
    await setGroupConfig({ invitationApproval: 'required' })
    await openSecondWorkspace()
    const pending = await insertPendingInvitation('wsAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.second, permission: 'write' },
    ])

    expect(await invite('orgAdmin', ['outsider'])).toMatchObject({
      successful: [],
      failed: [
        {
          email: emailOf('outsider'),
          error: expect.stringContaining('Cancel that invitation, or ask an organization admin to'),
        },
      ],
    })
    expect(await grantedWorkspaceIds(pending.id)).toEqual([f.workspaceIds.second])

    await revokeInvitationAsAdmin({ actorId: f.users.orgAdmin, invitationId: pending.id })
    expect(await invite('orgAdmin', ['outsider'])).toMatchObject({
      successful: [emailOf('outsider')],
      failed: [],
    })
  })

  it('refuses a durable invitation job adding a workspace to an invitation its sender now needs approval for', async () => {
    await setGroupConfig({ invitationApproval: 'required' })
    await openSecondWorkspace()
    const pending = await insertPendingInvitation('wsAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.second, permission: 'write' },
    ])
    /** Queued while the workspace admin still owned the organization. */
    await expect(provision('wsAdmin', 'outsider')).rejects.toThrow(
      'its inviter now needs approval there'
    )
    expect(await grantedWorkspaceIds(pending.id)).toEqual([f.workspaceIds.second])
  })

  it('admits an invitation Sim provisioned for an organization admin whose group requires approval', async () => {
    await setGroupConfig({ invitationApproval: 'required' })
    await provision('orgAdmin', 'outsider')

    expect(await acceptAs('outsider')).toMatchObject({
      success: true,
      acceptedWorkspaceIds: [f.workspaceIds.main],
      pendingApproval: [],
    })
    expect(await roleOf('outsider')).toBe('write')
  })

  it("adds a workspace to a colleague's pending invitation where they need no approval", async () => {
    await setGroupConfig({ invitationApproval: 'required' })
    await openSecondWorkspace()
    const pending = await insertPendingInvitation('wsAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
    ])

    expect(
      await invite('orgAdmin', ['outsider'], { workspaceIds: [f.workspaceIds.second] })
    ).toMatchObject({ successful: [emailOf('outsider')], failed: [] })
    expect((await grantedWorkspaceIds(pending.id)).sort()).toEqual(
      [f.workspaceIds.main, f.workspaceIds.second].sort()
    )
  })

  it('refuses resending an invitation sent before approval was required', async () => {
    await setGroupConfig({})
    const sent = await invite('wsAdmin', ['outsider'])
    expect(sent.successful).toEqual([emailOf('outsider')])
    await setGroupConfig({ invitationApproval: 'required' })

    await expect(
      resendInvitation.execute({
        principal: session('wsAdmin'),
        input: { invitationId: sent.invitations[0].id, workspaceId: f.workspaceIds.main },
      })
    ).rejects.toThrow("This invitation's inviter now needs approval for this workspace")
  })

  it("resends an organization admin's invitation for a workspace admin who would need approval", async () => {
    await setGroupConfig({ invitationApproval: 'required' })
    const sent = await insertPendingInvitation('orgAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
    ])

    await expect(
      resendInvitation.execute({
        principal: session('wsAdmin'),
        input: { invitationId: sent.id, workspaceId: f.workspaceIds.main },
      })
    ).resolves.toBeDefined()
  })

  it('refuses an organization admin resending an invitation its inviter now needs approval for', async () => {
    await setGroupConfig({ invitationApproval: 'required' })
    const sent = await insertPendingInvitation('wsAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
    ])

    await expect(
      resendInvitation.execute({
        principal: session('orgAdmin'),
        input: { invitationId: sent.id, workspaceId: f.workspaceIds.main },
      })
    ).rejects.toThrow("This invitation's inviter now needs approval for this workspace")
  })

  it('runs a role change and a membership request for the same person in one workspace without deadlocking', async () => {
    await grantRole('target', 'read')
    const deadlocksBefore = await deadlocks()
    const gate = await holdWorkspaceRow()

    const filing = invite('wsAdmin', ['target'])
    let roleChange: ReturnType<typeof updateWorkspacePermissionRecords> | undefined
    try {
      const filingPid = await waitForBlockedBy(gate.pid)
      roleChange = updateWorkspacePermissionRecords(
        f.workspaceIds.main,
        f.users.orgAdmin,
        [{ userId: f.users.target, permissions: 'admin' }],
        { actorHoldsGrants: true }
      )
      await vi.waitFor(async () => expect(await blockedBy([gate.pid, filingPid])).toHaveLength(2), {
        timeout: 5_000,
        interval: 25,
      })
    } finally {
      await gate.release()
    }

    expect(await filing).toMatchObject({ failed: [], requested: [{ email: emailOf('target') }] })
    await expect(roleChange).resolves.toHaveLength(1)
    expect(await roleOf('target')).toBe('admin')
    expect(await deadlocks()).toBe(deadlocksBefore)
  })

  it('approves a membership request while its approver is being removed from the workspace, without deadlocking', async () => {
    await invite('wsAdmin', ['target'])
    const [request] = await requestsFor('target')
    const { fingerprint } = await preview(request.id)
    const deadlocksBefore = await deadlocks()
    const retries = getMockLogger('DbTransaction').warn
    retries.mockClear()
    const gate = await holdWorkspaceRow()

    const approving = resolve(request.id, { action: 'apply', expectedFingerprint: fingerprint })
    let removing: ReturnType<typeof removeWorkspaceMemberRecord> | undefined
    try {
      const approvingPid = await waitForBlockedBy(gate.pid)
      removing = removeWorkspaceMemberRecord(
        f.workspaceIds.main,
        f.users.orgAdmin,
        {
          kind: 'user',
          userId: f.users.wsAdmin,
        },
        { actorId: f.users.wsAdmin }
      )
      await waitForBlockedBy(approvingPid)
    } finally {
      await gate.release()
    }

    const [approved, removed] = await Promise.allSettled([approving, removing])
    expect(approved).toMatchObject({ status: 'fulfilled', value: { changed: true } })
    expect(removed).toMatchObject({ status: 'rejected', reason: { code: 'validation' } })
    expect(await roleOf('target')).toBe('write')
    expect(await deadlocks()).toBe(deadlocksBefore)
    /** The retry's own log line, in case the database's deadlock counter lags. */
    expect(retries).not.toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ code: '40P01' })
    )
  })

  it.each([
    {
      filed: "an invitation's membership request",
      file: () => invite('wsAdmin', ['target'], { permission: 'admin' }),
    },
    {
      filed: "the invitee's own request",
      file: () =>
        createAccessRequest.execute({
          principal: session('target'),
          input: {
            scope: { kind: 'workspace', workspaceId: f.workspaceIds.main },
            target: { kind: 'feature', configKey: 'hideTablesTab' },
          },
        }),
    },
  ])(
    'accepts an invitation while $filed for the same workspace is filed, without deadlocking',
    async ({ file }) => {
      await setGroupConfig({ invitationApproval: 'required', hideTablesTab: true })
      await grantRole('target', 'read')
      const sent = await insertPendingInvitation('orgAdmin', emailOf('target'), [
        { workspaceId: f.workspaceIds.main, permission: 'write' },
      ])
      const deadlocksBefore = await deadlocks()
      const gate = await holdWorkspaceRow()

      const accepting = acceptInvitation({
        userId: f.users.target,
        userEmail: emailOf('target'),
        invitationId: sent.id,
        token: sent.token,
      })
      let filing: ReturnType<typeof file> | undefined
      try {
        const acceptingPid = await waitForBlockedBy(gate.pid)
        filing = file()
        await vi.waitFor(
          async () => expect(await blockedBy([gate.pid, acceptingPid])).toHaveLength(2),
          { timeout: 5_000, interval: 25 }
        )
      } finally {
        await gate.release()
      }

      expect(await accepting).toMatchObject({
        success: true,
        acceptedWorkspaceIds: [f.workspaceIds.main],
      })
      await filing
      expect(await roleOf('target')).toBe('write')
      expect(await requestsFor('target')).toMatchObject([{ status: 'pending' }])
      expect(await deadlocks()).toBe(deadlocksBefore)
    }
  )

  it('deletes a workspace while its invitation is being accepted, without deadlocking', async () => {
    const sent = await insertPendingInvitation('orgAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
    ])
    const deadlocksBefore = await deadlocks()
    const gate = await holdWorkspaceRow()

    const deletion = archiveWorkspace(f.workspaceIds.main, {
      requestId: 'fixture',
      actor: { kind: 'system' },
    })
    let accepting: ReturnType<typeof acceptInvitation> | undefined
    try {
      const deletionPid = await waitForBlockedBy(gate.pid)
      accepting = acceptInvitation({
        userId: f.users.outsider,
        userEmail: emailOf('outsider'),
        invitationId: sent.id,
        token: sent.token,
      })
      await vi.waitFor(
        async () => expect(await blockedBy([gate.pid, deletionPid])).toHaveLength(2),
        { timeout: 5_000, interval: 25 }
      )
    } finally {
      await gate.release()
    }

    const [deletionOutcome, acceptingOutcome] = await Promise.allSettled([deletion, accepting])
    expect(deletionOutcome).toMatchObject({ status: 'fulfilled', value: { archived: true } })
    expect(acceptingOutcome).toEqual({
      status: 'fulfilled',
      value: { success: false, kind: 'already-processed' },
    })
    expect(await roleOf('outsider')).toBeNull()
    expect(await deadlocks()).toBe(deadlocksBefore)
  })

  it('refuses deleting a workspace someone is invited to meanwhile, and deletes it on a retry', async () => {
    await setGroupConfig({})
    const gate = await holdWorkspaceRow()
    const sending = invite('orgAdmin', ['outsider'])
    const remove = () =>
      archiveWorkspace(f.workspaceIds.main, { requestId: 'fixture', actor: { kind: 'system' } })
    let deletion: ReturnType<typeof remove> | undefined
    try {
      const sendingPid = await waitForBlockedBy(gate.pid)
      deletion = remove()
      await waitForBlockedBy(sendingPid)
    } finally {
      await gate.release()
    }

    const [sendingOutcome, deletionOutcome] = await Promise.allSettled([sending, deletion])
    expect(sendingOutcome).toMatchObject({ value: { successful: [emailOf('outsider')] } })
    expect(deletionOutcome).toMatchObject({ status: 'rejected', reason: { code: 'conflict' } })
    await expect(remove()).resolves.toMatchObject({ archived: true })
    expect(
      await db
        .select({ status: invitation.status })
        .from(invitation)
        .where(eq(invitation.organizationId, f.orgId))
    ).toEqual([{ status: 'cancelled' }])
  })

  it('lets the inviter withdraw their request while they are still a workspace admin', async () => {
    const requestId = await fileForTarget()
    const withdraw = (name: UserName) =>
      cancelAccessRequest.execute({
        principal: session(name),
        input: { scope: { kind: 'workspace', workspaceId: f.workspaceIds.main }, requestId },
      })
    await db
      .update(permissions)
      .set({ permissionType: 'write' })
      .where(
        and(eq(permissions.userId, f.users.wsAdmin), eq(permissions.entityId, f.workspaceIds.main))
      )

    await expect(withdraw('wsAdmin')).rejects.toThrow('Only an admin of the workspace')
    await db
      .update(permissions)
      .set({ permissionType: 'admin' })
      .where(
        and(eq(permissions.userId, f.users.wsAdmin), eq(permissions.entityId, f.workspaceIds.main))
      )
    const withdrawn = await withdraw('wsAdmin')

    expect(withdrawn.request.status).toBe('cancelled')
    expect(await decidedEvents(requestId)).toHaveLength(1)
  })

  it('closes an expired request as expired when an admin declines it', async () => {
    const requestId = await fileForTarget()
    await db
      .update(permissionAccessRequest)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(permissionAccessRequest.id, requestId))

    const declined = await resolve(requestId, { action: 'decline', reason: 'No' })

    expect(declined.request).toMatchObject({
      status: 'closed',
      decisionReason: 'Expired after 30 days',
    })
  })

  it('leaves expired requests out of the pending cap', async () => {
    await db.insert(permissionAccessRequest).values(
      Array.from({ length: 100 }, (_, index) => ({
        id: generateId(),
        organizationId: f.orgId,
        requesterId: f.users.target,
        workspaceId: f.workspaceIds.second,
        scopeKey: `workspace:expired-${index}`,
        targetKey: 'workspace_membership:member',
        target: { kind: 'workspace_membership', id: 'member', permission: 'read' },
        targetLabel: 'Join Second',
        membershipId: 'stale',
        createdAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000),
        expiresAt: new Date(Date.now() - 60_000),
      }))
    )

    const result = await invite('wsAdmin', ['target'])

    expect(result.failed).toEqual([])
    expect(result.requested).toHaveLength(1)
  })

  it('leaves a request this version cannot read out of the queue instead of failing it', async () => {
    const requestId = await fileForTarget()
    await db.insert(permissionAccessRequest).values({
      id: generateId(),
      organizationId: f.orgId,
      requesterId: f.users.wsAdmin2,
      scopeKey: `organization:${f.orgId}`,
      targetKey: 'future_kind:x',
      target: { kind: 'future_kind', id: 'x' },
      targetLabel: 'From a newer version',
      membershipId: 'future',
    })

    const queue = await listOrganizationAccessRequests.execute({
      principal: session('orgAdmin'),
      input: { organizationId: f.orgId, limit: 10, offset: 0 },
    })

    expect(queue.requests.map((request) => request.id)).toEqual([requestId])
  })

  it('returns the pending request to a second admin inviting the same person, and to a concurrent one', async () => {
    const [first, concurrent] = await Promise.all([
      invite('wsAdmin', ['target']),
      invite('wsAdmin2', ['target']),
    ])
    const again = await invite('wsAdmin2', ['target'], { permission: 'admin' })

    const ids = [first, concurrent, again].map((result) => result.requested[0].requestId)
    expect(new Set(ids).size).toBe(1)
    expect([first, concurrent].map((result) => result.requested[0].alreadyPending).sort()).toEqual([
      false,
      true,
    ])
    expect(again.requested[0].alreadyPending).toBe(true)
    expect(await requestsFor('target')).toHaveLength(1)
  })

  it('refuses the filer and the requester resolving the request', async () => {
    const requestId = await fileForTarget()
    await db
      .update(member)
      .set({ role: 'admin' })
      .where(
        and(
          eq(member.organizationId, f.orgId),
          inArray(member.userId, [f.users.wsAdmin, f.users.target])
        )
      )

    const filerView = await preview(requestId, 'wsAdmin')
    expect(filerView).toMatchObject({ canApply: false })
    await expect(
      resolve(requestId, { action: 'apply', expectedFingerprint: filerView.fingerprint }, 'wsAdmin')
    ).rejects.toThrow('Another organization admin must resolve')
    await expect(
      resolve(requestId, { action: 'decline', reason: 'Mine' }, 'target')
    ).rejects.toThrow('Another organization admin must resolve')
    expect(await requestsFor('target')).toMatchObject([{ status: 'pending' }])
  })

  it('applies a lowered permission, refuses a raised one, and tells the invitee as an invitation would', async () => {
    const requestId = await fileForTarget()
    const view = await preview(requestId)
    expect(view).toMatchObject({
      resolutionKind: 'workspace_membership',
      canApply: true,
      membership: {
        workspace: { id: f.workspaceIds.main, name: 'Main' },
        requestedPermission: 'write',
        currentPermission: null,
      },
    })

    await expect(
      resolve(requestId, {
        action: 'apply',
        expectedFingerprint: view.fingerprint,
        permission: 'admin',
      })
    ).rejects.toThrow('never a higher one')
    expect(await roleOf('target')).toBeNull()

    const applied = await resolve(requestId, {
      action: 'apply',
      expectedFingerprint: view.fingerprint,
      permission: 'read',
    })

    expect(applied.request.status).toBe('fulfilled')
    expect(await roleOf('target')).toBe('read')
    const fulfilled = await preview(requestId)
    expect(fulfilled).toMatchObject({
      resolutionKind: 'workspace_membership',
      membership: { requestedPermission: 'write', appliedPermission: 'read' },
    })
    const added = await db
      .select({ payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(eq(outboxEvent.eventType, 'invitation.send-workspace-added'))
    expect(
      added.filter((row) => (row.payload as { email?: string }).email === emailOf('target'))
    ).toHaveLength(1)
  })

  it('refuses a stale preview after the invitee gains access another way', async () => {
    const requestId = await fileForTarget()
    const view = await preview(requestId)
    await db.insert(permissions).values({
      id: generateId(),
      userId: f.users.target,
      entityType: 'workspace',
      entityId: f.workspaceIds.main,
      permissionType: 'read',
    })

    await expect(
      resolve(requestId, { action: 'apply', expectedFingerprint: view.fingerprint })
    ).rejects.toThrow('Review the updated preview')
    expect(await roleOf('target')).toBe('read')
  })

  it('cancels the request when its workspace is deleted, and announces it', async () => {
    const requestId = await fileForTarget()

    await archiveWorkspace(f.workspaceIds.main, { requestId: 'fixture', actor: { kind: 'system' } })

    expect(await requestsFor('target')).toMatchObject([
      { status: 'cancelled', decisionReason: 'The workspace was deleted.' },
    ])
    expect(await decidedEvents(requestId)).toHaveLength(1)
  })

  it('cancels the request when the invitee moves to another organization', async () => {
    const requestId = await fileForTarget()

    const transfer = await transferUserBetweenOrganizations({
      userId: f.users.target,
      sourceOrganizationId: f.orgId,
      destinationOrganizationId: f.otherOrgId,
      role: 'member',
    })

    expect(transfer).toMatchObject({ success: true })
    expect(await requestsFor('target')).toMatchObject([
      { status: 'cancelled', decisionReason: 'They left the organization.' },
    ])
    expect(await decidedEvents(requestId)).toHaveLength(1)
  })

  it('cancels the request when the invitee leaves the organization, and announces it', async () => {
    const requestId = await fileForTarget()
    const [membership] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, f.orgId), eq(member.userId, f.users.target)))

    const removal = await removeUserFromOrganization({
      userId: f.users.target,
      organizationId: f.orgId,
      memberId: membership.id,
      skipBillingLogic: true,
    })

    expect(removal.success).toBe(true)
    expect(await requestsFor('target')).toMatchObject([
      { status: 'cancelled', decisionReason: 'They left the organization.' },
    ])
    expect(await decidedEvents(requestId)).toHaveLength(1)
  })

  it('deletes the personal grants of someone who leaves the organization, and takes them off shared ones', async () => {
    const grantFor = (personalUserId?: string) =>
      db.transaction(async (tx) => {
        const id = await insertAccessGrantRecord(tx, f.orgId, null, {
          audience: 'people',
          ...(personalUserId ? { personalUserId } : {}),
          name: personalUserId ? 'Personal' : 'Shared',
          reason: 'Fixture',
          endsAt: null,
          items: [{ key: 'feature:hideTablesTab', includedForKey: null, parentKeys: [] }],
          workspaceIds: [f.workspaceIds.main],
          directoryGroupId: null,
        })
        await insertAccessGrantMembers(tx, f.orgId, id, null, [
          { userId: f.users.target, endsAt: null },
        ])
        return id
      })
    const personalId = await grantFor(f.users.target)
    const sharedId = await grantFor()
    const [membership] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, f.orgId), eq(member.userId, f.users.target)))

    await removeUserFromOrganization({
      userId: f.users.target,
      organizationId: f.orgId,
      memberId: membership.id,
      skipBillingLogic: true,
    })

    const remaining = await db
      .select({ id: accessGrant.id })
      .from(accessGrant)
      .where(inArray(accessGrant.id, [personalId, sharedId]))
    expect(remaining).toEqual([{ id: sharedId }])
    expect(
      await db.select().from(accessGrantMember).where(eq(accessGrantMember.grantId, sharedId))
    ).toEqual([])
  })

  it('expires: preview says so, the sweep closes it, and inviting again files a new one', async () => {
    const requestId = await fileForTarget()
    await db
      .update(permissionAccessRequest)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(permissionAccessRequest.id, requestId))

    expect(await preview(requestId)).toMatchObject({
      canApply: false,
      unavailableReason: 'This request expired. Invite them again to send a new one.',
    })
    const refiled = await invite('wsAdmin', ['target'])
    expect(refiled.requested[0]).toMatchObject({ alreadyPending: false })
    expect(refiled.requested[0].requestId).not.toBe(requestId)
    expect((await requestsFor('target')).find((request) => request.id === requestId)).toMatchObject(
      { status: 'closed', decisionReason: 'Expired after 30 days' }
    )

    await db
      .update(permissionAccessRequest)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(permissionAccessRequest.id, refiled.requested[0].requestId))
    await expirePendingAccessRequests()
    expect(await requestsFor('target')).toMatchObject([{ status: 'closed' }, { status: 'closed' }])
    expect(await decidedEvents(refiled.requested[0].requestId)).toHaveLength(1)
    expect(
      await db
        .select({ action: auditLog.action, actorId: auditLog.actorId })
        .from(auditLog)
        .where(eq(auditLog.resourceId, refiled.requested[0].requestId))
    ).toContainEqual({ action: 'permission_access_request.closed', actorId: null })
  })

  it('leaves a request the sweep already closed as it is when a filing that read it as pending closes it', async () => {
    const requestId = await fileForTarget()
    await db
      .update(permissionAccessRequest)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(permissionAccessRequest.id, requestId))
    await expirePendingAccessRequests()

    const stale = await db.transaction((tx) =>
      decidePendingAccessRequest(tx, requestId, {
        status: 'closed',
        decisionReason: 'Stale filing',
      })
    )
    expect(stale).toBeUndefined()
    expect(await requestsFor('target')).toMatchObject([
      { status: 'closed', decisionReason: 'Expired after 30 days' },
    ])
    expect(await decidedEvents(requestId)).toHaveLength(1)
  })

  it('marks a request whose access the directory now owns as not applicable, and keeps it pending', async () => {
    const requestId = await fileForTarget()
    await mapTargetThroughDirectory()

    const view = await preview(requestId)

    expect(view).toMatchObject({
      canApply: false,
      unavailableReason: expect.stringContaining('managed by the organization’s identity provider'),
    })
    await expect(
      resolve(requestId, { action: 'apply', expectedFingerprint: view.fingerprint })
    ).rejects.toMatchObject({ detailCode: 'SCIM_MANAGED_MEMBERSHIP' })
    expect(await requestsFor('target')).toMatchObject([{ status: 'pending', decision: null }])
    expect(await roleOf('target')).toBeNull()
  })

  it('refuses filing a request for access the directory owns', async () => {
    await mapTargetThroughDirectory()

    const result = await invite('wsAdmin', ['target'])

    expect(result).toMatchObject({
      requested: [],
      failed: [
        {
          email: emailOf('target'),
          error: expect.stringContaining('managed by the organization’s identity provider'),
        },
      ],
    })
    expect(await requestsFor('target')).toHaveLength(0)
  })

  it('refuses the invitation while the organization has requests turned off', async () => {
    await db.insert(organizationAccessRequestSettings).values({
      organizationId: f.orgId,
      allowRequests: false,
    })

    const result = await invite('wsAdmin', ['target'])

    expect(result.failed).toEqual([
      { email: emailOf('target'), error: 'Access requests are paused for this organization' },
    ])
    expect(await requestsFor('target')).toHaveLength(0)
  })

  it('announces a membership request with who filed it and when it expires', async () => {
    await subscribeToAccessRequestEvents()
    const requestId = await fileForTarget()
    const [request] = await requestsFor('target')

    expect(await accessRequestEvents('access_request.created')).toEqual([
      {
        accessRequest: expect.objectContaining({
          id: requestId,
          filedBy: { kind: 'user', id: f.users.wsAdmin },
          expiresAt: request.expiresAt?.toISOString(),
        }),
      },
    ])
  })

  it('lets an organization key with access-requests:review resolve it, recording the key as its decider', async () => {
    await subscribeToAccessRequestEvents()
    const requestId = await fileForTarget()
    const view = await preview(requestId)

    const response = await resolveWithKey(requestId, {
      action: 'apply',
      expectedFingerprint: view.fingerprint,
      permission: 'read',
    })

    const decidedBy = { kind: 'organization_api_key', id: f.reviewKeyId, name: 'Review bot' }
    expect(response).toMatchObject({
      status: 200,
      body: { data: { status: 'fulfilled', decidedBy } },
    })
    expect(await roleOf('target')).toBe('read')
    expect(await requestsFor('target')).toMatchObject([
      {
        decidedBy: null,
        decidedByKind: 'organization_api_key',
        decidedByApiKeyId: f.reviewKeyId,
        decidedByName: 'Review bot',
      },
    ])
    expect(await accessRequestEvents('access_request.resolved')).toEqual([
      {
        accessRequest: expect.objectContaining({
          id: requestId,
          status: 'fulfilled',
          resolvedBy: { kind: 'organization_api_key', id: f.reviewKeyId },
          appliedPermission: 'read',
        }),
      },
    ])
  })

  it("withholds an accepted invitation's approval workspace and files the request, granting the rest", async () => {
    await openSecondWorkspace()
    const sent = await insertPendingInvitation('wsAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
      { workspaceId: f.workspaceIds.second, permission: 'write' },
    ])

    const accepted = await acceptInvitation({
      userId: f.users.outsider,
      userEmail: emailOf('outsider'),
      invitationId: sent.id,
      token: sent.token,
    })

    expect(accepted).toMatchObject({
      success: true,
      acceptedWorkspaceIds: [f.workspaceIds.second],
      pendingApproval: [{ workspaceId: f.workspaceIds.main, requestId: expect.any(String) }],
    })
    expect(await roleOf('outsider')).toBeNull()
    expect(await roleOf('outsider', f.workspaceIds.second)).toBe('write')
    expect(await requestsFor('outsider')).toMatchObject([
      {
        status: 'pending',
        workspaceId: f.workspaceIds.main,
        filedByUserId: f.users.wsAdmin,
        target: { kind: 'workspace_membership', permission: 'write' },
      },
    ])
  })

  it('withholds the grant without a request once the inviter is no longer a workspace admin', async () => {
    const sent = await insertPendingInvitation('wsAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
    ])
    await db
      .update(permissions)
      .set({ permissionType: 'read' })
      .where(
        and(eq(permissions.userId, f.users.wsAdmin), eq(permissions.entityId, f.workspaceIds.main))
      )

    const accepted = await acceptInvitation({
      userId: f.users.outsider,
      userEmail: emailOf('outsider'),
      invitationId: sent.id,
      token: sent.token,
    })

    expect(accepted).toMatchObject({
      success: true,
      acceptedWorkspaceIds: [],
      pendingApproval: [],
      withheldWorkspaceIds: [f.workspaceIds.main],
    })
    expect(await roleOf('outsider')).toBeNull()
    expect(await requestsFor('outsider')).toHaveLength(0)
  })

  it('withholds a grant from an inviter who has since left the organization', async () => {
    /** Approval comes from the group governing the workspace; the organization default is open. */
    await setGroupConfig({})
    await db.insert(permissionGroup).values({
      id: f.openGroupId,
      organizationId: f.orgId,
      name: 'Needs approval',
      config: APPROVAL_CONFIG,
      createdBy: f.users.orgOwner,
    })
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: f.openGroupId,
      workspaceId: f.workspaceIds.main,
      organizationId: f.orgId,
    })
    const sent = await insertPendingInvitation('wsAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
    ])
    /** Leaving removes the inviter's membership and workspace access. */
    await db
      .delete(member)
      .where(and(eq(member.organizationId, f.orgId), eq(member.userId, f.users.wsAdmin)))
    await db.delete(permissions).where(eq(permissions.userId, f.users.wsAdmin))

    const accepted = await acceptInvitation({
      userId: f.users.outsider,
      userEmail: emailOf('outsider'),
      invitationId: sent.id,
      token: sent.token,
    })

    expect(accepted).toMatchObject({
      success: true,
      acceptedWorkspaceIds: [],
      pendingApproval: [],
      withheldWorkspaceIds: [f.workspaceIds.main],
    })
    expect(await roleOf('outsider')).toBeNull()
  })

  it('still grants an invitation from an inviter who left an organization without approval', async () => {
    await setGroupConfig({})
    const sent = await insertPendingInvitation('wsAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
    ])
    await db
      .delete(member)
      .where(and(eq(member.organizationId, f.orgId), eq(member.userId, f.users.wsAdmin)))
    await db.delete(permissions).where(eq(permissions.userId, f.users.wsAdmin))

    const accepted = await acceptInvitation({
      userId: f.users.outsider,
      userEmail: emailOf('outsider'),
      invitationId: sent.id,
      token: sent.token,
    })

    expect(accepted).toMatchObject({
      success: true,
      acceptedWorkspaceIds: [f.workspaceIds.main],
      withheldWorkspaceIds: [],
    })
    expect(await roleOf('outsider')).toBe('write')
  })

  it('lets the invitee join through an organization invitation whose every grant is withheld', async () => {
    await db.insert(organizationAccessRequestSettings).values({
      organizationId: f.orgId,
      allowRequests: false,
    })
    const sent = await insertPendingInvitation('wsAdmin', emailOf('outsider'), [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
    ])
    await db.update(invitation).set({ kind: 'organization' }).where(eq(invitation.id, sent.id))

    const accepted = await acceptInvitation({
      userId: f.users.outsider,
      userEmail: emailOf('outsider'),
      invitationId: sent.id,
      token: sent.token,
    })

    expect(accepted).toMatchObject({
      success: true,
      acceptedWorkspaceIds: [],
      withheldWorkspaceIds: [f.workspaceIds.main],
    })
    const [joined] = await db
      .select({ role: member.role })
      .from(member)
      .where(and(eq(member.organizationId, f.orgId), eq(member.userId, f.users.outsider)))
    expect(joined).toEqual({ role: 'member' })
    expect(await roleOf('outsider')).toBeNull()
  })

  it("refuses a workspace admin raising a pending invitation's permission, and lets them lower it", async () => {
    const sent = await insertPendingInvitation('orgAdmin', 'stranger@invite-approval.test', [
      { workspaceId: f.workspaceIds.main, permission: 'write' },
    ])
    const edit = (permission: 'admin' | 'write' | 'read') =>
      updateInvitation({
        actorId: f.users.wsAdmin,
        invitationId: sent.id,
        grants: [{ workspaceId: f.workspaceIds.main, permission }],
      })

    await expect(edit('admin')).resolves.toEqual({
      success: false,
      kind: 'approval-required',
      workspaceId: f.workspaceIds.main,
    })
    await expect(edit('read')).resolves.toMatchObject({ success: true })
    const [grant] = await db
      .select({ permission: invitationWorkspaceGrant.permission })
      .from(invitationWorkspaceGrant)
      .where(eq(invitationWorkspaceGrant.invitationId, sent.id))
    expect(grant.permission).toBe('read')
  })

  it("refuses a workspace admin raising a member's role, and lets them lower it", async () => {
    await grantRole('target', 'write')

    await expect(
      updateWorkspacePermissionRecords(
        f.workspaceIds.main,
        f.users.wsAdmin,
        [{ userId: f.users.target, permissions: 'admin' }],
        { actorHoldsGrants: true }
      )
    ).rejects.toThrow("needs an organization admin to approve raising a member's access")
    expect(await roleOf('target')).toBe('write')

    await updateWorkspacePermissionRecords(
      f.workspaceIds.main,
      f.users.wsAdmin,
      [{ userId: f.users.target, permissions: 'read' }],
      { actorHoldsGrants: true }
    )
    expect(await roleOf('target')).toBe('read')
    await updateWorkspacePermissionRecords(
      f.workspaceIds.main,
      f.users.orgAdmin,
      [{ userId: f.users.target, permissions: 'admin' }],
      { actorHoldsGrants: true }
    )
    expect(await roleOf('target')).toBe('admin')
  })

  it('leaves a member workspace under the ordinary invitation setting, without approval', async () => {
    await setGroupConfig({ invitationApproval: 'required' })
    await insertWorkspaceFixture(db, {
      id: f.workspaceIds.member,
      name: 'Member workspace',
      ownerId: f.users.wsAdmin,
      billedAccountUserId: f.users.orgOwner,
      organizationId: f.orgId,
      memberUserId: f.users.wsAdmin,
      workspaceMode: 'organization',
    })
    await grantRole('wsAdmin', 'admin', f.workspaceIds.member)

    const result = await invite('wsAdmin', ['target'], { workspaceIds: [f.workspaceIds.member] })

    expect(result).toMatchObject({ added: [emailOf('target')], requested: [], failed: [] })
    expect(await roleOf('target', f.workspaceIds.member)).toBe('write')
    expect(await requestsFor('target')).toHaveLength(0)
  })

  it('runs a role change and an invitation by the same admin in two workspaces without deadlocking', async () => {
    await setGroupConfig({})
    await grantRole('target', 'read')
    const deadlocksBefore = await deadlocks()
    const blocked = async () => {
      const rows = await db.execute<{ pid: number }>(sql`
        select pid from pg_stat_activity
        where datname = current_database() and cardinality(pg_blocking_pids(pid)) > 0
      `)
      return rows.length
    }
    /** Holds the organization's permission-group lock so both writers queue behind it. */
    const gate = { holding: () => {}, release: () => {} }
    const held = new Promise<void>((resolve) => {
      gate.holding = resolve
    })
    const released = new Promise<void>((resolve) => {
      gate.release = resolve
    })
    const holder = db.transaction(async (tx) => {
      await acquirePermissionGroupOrgLock(tx, f.orgId)
      gate.holding()
      await released
    })
    await held

    const roleChange = updateWorkspacePermissionRecords(
      f.workspaceIds.main,
      f.users.wsAdmin,
      [{ userId: f.users.target, permissions: 'write' }],
      { actorHoldsGrants: true }
    )
    let sending: ReturnType<typeof invite> | undefined
    try {
      await vi.waitFor(async () => expect(await blocked()).toBe(1), {
        timeout: 5_000,
        interval: 25,
      })
      sending = invite('wsAdmin', ['stranger@invite-approval.test'], {
        workspaceIds: [f.workspaceIds.second],
      })
      await vi.waitFor(async () => expect(await blocked()).toBe(2), {
        timeout: 5_000,
        interval: 25,
      })
    } finally {
      gate.release()
      await holder
    }

    await expect(roleChange).resolves.toHaveLength(1)
    expect(await sending).toMatchObject({
      successful: ['stranger@invite-approval.test'],
      failed: [],
    })
    expect(await roleOf('target')).toBe('write')
    expect(await deadlocks()).toBe(deadlocksBefore)
  })

  it("refuses changing a member's role in a retired workspace", async () => {
    await grantRole('target', 'read')
    await db
      .update(workspace)
      .set({ retiredAt: new Date() })
      .where(eq(workspace.id, f.workspaceIds.main))

    await expect(
      updateWorkspacePermissionRecords(
        f.workspaceIds.main,
        f.users.orgAdmin,
        [{ userId: f.users.target, permissions: 'write' }],
        { actorHoldsGrants: true }
      )
    ).rejects.toMatchObject({ detailCode: 'WORKSPACE_RETIRED' })
    expect(await roleOf('target')).toBe('read')
  })

  it('closes the pending request once an organization admin sets that access, naming them its decider', async () => {
    await subscribeToAccessRequestEvents()
    const requestId = await fileForTarget()

    await setWorkspaceMember.execute({
      principal: session('orgAdmin'),
      input: { workspaceId: f.workspaceIds.main, userId: f.users.target, role: 'write' },
    })

    await expectClosedBy(requestId, 'orgAdmin')
    expect(await decidedEvents(requestId)).toHaveLength(1)
  })

  it('closes the pending request once an organization admin invites the member, naming them its decider', async () => {
    await subscribeToAccessRequestEvents()
    const requestId = await fileForTarget()

    const result = await invite('orgAdmin', ['target'])

    expect(result.added).toEqual([emailOf('target')])
    await expectClosedBy(requestId, 'orgAdmin')
    expect(await decidedEvents(requestId)).toHaveLength(1)
  })

  it('closes the pending request once the role editor raises the member to it, naming the editor its decider', async () => {
    await grantRole('target', 'read')
    await subscribeToAccessRequestEvents()
    const requestId = await fileForTarget()

    await updateWorkspacePermissionRecords(
      f.workspaceIds.main,
      f.users.orgAdmin,
      [{ userId: f.users.target, permissions: 'write' }],
      { actorHoldsGrants: true }
    )

    await expectClosedBy(requestId, 'orgAdmin')
  })

  it('closes the pending request once the member accepts an invitation granting it, naming the inviter its decider', async () => {
    await subscribeToAccessRequestEvents()
    const requestId = await fileForTarget()
    const sent = await insertPendingInvitation('orgAdmin', emailOf('target'), [
      { workspaceId: f.workspaceIds.main, permission: 'admin' },
    ])

    const accepted = await acceptInvitation({
      userId: f.users.target,
      userEmail: emailOf('target'),
      invitationId: sent.id,
      token: sent.token,
    })

    expect(accepted).toMatchObject({ success: true, acceptedWorkspaceIds: [f.workspaceIds.main] })
    await expectClosedBy(requestId, 'orgAdmin')
  })

  it('cancels the pending request when its workspace leaves the organization', async () => {
    const requestId = await fileForTarget()

    await detachOrganizationWorkspaces(f.orgId)

    expect(await requestsFor('target')).toMatchObject([
      { status: 'cancelled', decisionReason: 'The workspace left the organization.' },
    ])
    expect(await decidedEvents(requestId)).toHaveLength(1)
  })

  it('drops workspaces that leave the organization from its groups and grants', async () => {
    const grantId = await db.transaction((tx) =>
      insertAccessGrantRecord(tx, f.orgId, null, {
        audience: 'people',
        name: 'Left workspace',
        reason: 'Fixture',
        endsAt: null,
        items: [{ key: 'feature:hideTablesTab', includedForKey: null, parentKeys: [] }],
        workspaceIds: [f.workspaceIds.second],
        directoryGroupId: null,
      })
    )
    await openSecondWorkspace()

    await detachOrganizationWorkspaces(f.orgId)

    expect(
      await db
        .select()
        .from(permissionGroupWorkspace)
        .where(eq(permissionGroupWorkspace.workspaceId, f.workspaceIds.second))
    ).toEqual([])
    expect(
      await db.select().from(accessGrantScope).where(eq(accessGrantScope.grantId, grantId))
    ).toEqual([])
  })

  it('tells a workspace admin their invitations cannot work while requests are turned off', async () => {
    await db.insert(organizationAccessRequestSettings).values({
      organizationId: f.orgId,
      allowRequests: false,
    })
    const viewerApproval = async (name: UserName) =>
      (
        await readUserPermissionConfig.execute({
          principal: session(name),
          input: { workspaceId: f.workspaceIds.main },
        })
      ).invitationApproval

    expect(await viewerApproval('wsAdmin')).toBe('unavailable')
    expect(await viewerApproval('orgAdmin')).toBe('none')
  })
})
