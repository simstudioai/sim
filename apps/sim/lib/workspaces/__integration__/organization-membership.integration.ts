import { db } from '@sim/db'
import type { OrganizationApiKeyScope } from '@sim/db/organization-api-key-scopes'
import {
  apiKey,
  auditLog,
  invitation,
  invitationWorkspaceGrant,
  member,
  organization,
  organizationApiKey,
  outboxEvent,
  permissions,
  project,
  scimConnection,
  scimGroupMapping,
  scimUser,
  user,
  userStats,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { envFlagsMock } from '@sim/testing/mocks/env-flags.mock'
import { generateId, generateShortId } from '@sim/utils/id'
import { and, asc, eq, inArray, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { hashApiKey } from '@/lib/api-key/crypto'
import { updateWorkspacePermissions } from '@/lib/workspaces/application/manage-permissions'
import { workspaceMemberOperations } from '@/lib/workspaces/application/operations'
import {
  acquireWorkspaceMembershipLocks,
  setWorkspaceMembershipTx,
} from '@/lib/workspaces/permissions/membership-store'
import {
  DELETE as removeMember,
  PATCH as updateMember,
  PUT as setMember,
} from '@/app/api/v2/workspaces/[workspaceId]/members/[userId]/route'
import { addGroupMembers, insertScimGroup } from '@/ee/scim/lib/repository/groups'

/** Directory provisioning on a self-hosted deployment, so a locked SCIM mapping is refused. */
vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isScimEnabled: true }))

const USER_NAMES = [
  'orgOwner',
  'orgAdmin',
  'wsAdmin',
  'wsOwner',
  'billing',
  'target',
  'writer',
  'managed',
  'memberWsUser',
  'outsider',
  'otherOwner',
] as const
type UserName = (typeof USER_NAMES)[number]
const ORG_MEMBERS: readonly UserName[] = USER_NAMES.filter(
  (name) => name !== 'outsider' && name !== 'otherOwner'
)
const PERSONAL_KEY_HOLDERS = ['orgAdmin', 'wsAdmin'] as const

/** A fresh pair of organizations, users, workspaces, and credentials for every test. */
function newFixture() {
  const workspaceIds = {
    main: generateId(),
    /** Its only explicit Admin is `wsAdmin`; the owner and billing account hold no grant. */
    lastAdmin: generateId(),
    memberWorkspace: generateId(),
    retired: generateId(),
    archived: generateId(),
    otherOrg: generateId(),
  }
  return {
    orgId: generateId(),
    otherOrgId: generateId(),
    scimConnectionId: generateId(),
    workspaceIds,
    users: Object.fromEntries(USER_NAMES.map((name) => [name, generateId()])) as Record<
      UserName,
      string
    >,
    personalKeys: Object.fromEntries(
      PERSONAL_KEY_HOLDERS.map((name) => [name, `sk-sim-fixture-${generateId()}`])
    ) as Record<(typeof PERSONAL_KEY_HOLDERS)[number], string>,
    workspaceKey: `sk-sim-fixture-${generateId()}`,
    orgKey: `sk-sim-org-${generateShortId(24)}`,
    unscopedOrgKey: `sk-sim-org-${generateShortId(24)}`,
    otherOrgKey: `sk-sim-org-${generateShortId(24)}`,
  }
}

let f = newFixture()

/** The outbox event a direct grant's "you've been added" email rides on. */
const DIRECT_GRANT_EMAIL = 'invitation.send-workspace-added'

async function call(
  apiKeyValue: string,
  method: 'PUT' | 'PATCH' | 'DELETE',
  target: string,
  options: { workspace?: string; body?: unknown } = {}
) {
  const scope = options.workspace ?? f.workspaceIds.main
  const headers = new Headers({ 'x-forwarded-for': '127.0.0.1', 'X-API-Key': apiKeyValue })
  if (options.body !== undefined) headers.set('Content-Type', 'application/json')
  const request = new NextRequest(`http://localhost/api/v2/workspaces/${scope}/members/${target}`, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
  const context = { params: Promise.resolve({ workspaceId: scope, userId: target }) }
  const handler = method === 'PUT' ? setMember : method === 'PATCH' ? updateMember : removeMember
  const response = await handler(request, context)
  const body = await response.json()
  if (body?.error) {
    const { requestId, ...error } = body.error
    expect(requestId).toBe(response.headers.get('x-request-id'))
    body.error = error
  }
  return { status: response.status, body }
}

async function roleOf(target: string, scope = f.workspaceIds.main) {
  const [row] = await db
    .select({ role: permissions.permissionType })
    .from(permissions)
    .where(
      and(
        eq(permissions.entityType, 'workspace'),
        eq(permissions.entityId, scope),
        eq(permissions.userId, target)
      )
    )
  return row?.role ?? null
}

function auditRows(action: string, scope = f.workspaceIds.main) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.workspaceId, scope), eq(auditLog.action, action)))
    .orderBy(asc(auditLog.createdAt))
}

/** A removal's audit is written after the response; wait for the expected row count. */
async function awaitAudit(action: string, count: number, scope = f.workspaceIds.main) {
  return vi.waitFor(
    async () => {
      const rows = await auditRows(action, scope)
      expect(rows).toHaveLength(count)
      return rows
    },
    { timeout: 5_000, interval: 100 }
  )
}

const emailOf = (name: UserName) => `${f.users[name]}@organization-membership.test`

async function seed() {
  const { users, workspaceIds } = f
  const now = new Date()
  const userIds = Object.values(users)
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
  await db.insert(userStats).values(userIds.map((id) => ({ id: generateId(), userId: id })))
  await db.insert(organization).values([
    { id: f.orgId, name: 'Membership fixture', slug: `membership-${f.orgId}`, createdAt: now },
    { id: f.otherOrgId, name: 'Other fixture', slug: `membership-${f.otherOrgId}`, createdAt: now },
  ])
  await db.insert(member).values([
    ...ORG_MEMBERS.map((name) => ({
      id: generateId(),
      userId: users[name],
      organizationId: f.orgId,
      role: name === 'orgOwner' ? 'owner' : name === 'orgAdmin' ? 'admin' : 'member',
    })),
    { id: generateId(), userId: users.otherOwner, organizationId: f.otherOrgId, role: 'owner' },
  ])
  const orgWorkspace = (id: string, overrides: Record<string, unknown> = {}) => ({
    id,
    name: 'Membership fixture',
    ownerId: users.wsOwner,
    billedAccountUserId: users.billing,
    organizationId: f.orgId,
    workspaceMode: 'organization' as const,
    allowPersonalApiKeys: true,
    ...overrides,
  })
  await insertWorkspaceFixture(db, [
    orgWorkspace(workspaceIds.main),
    orgWorkspace(workspaceIds.lastAdmin, { ownerId: users.billing }),
    orgWorkspace(workspaceIds.memberWorkspace, {
      ownerId: users.memberWsUser,
      memberUserId: users.memberWsUser,
    }),
    orgWorkspace(workspaceIds.retired, { retiredAt: now }),
    orgWorkspace(workspaceIds.archived, { archivedAt: now }),
    orgWorkspace(workspaceIds.otherOrg, {
      ownerId: users.otherOwner,
      billedAccountUserId: users.otherOwner,
      organizationId: f.otherOrgId,
    }),
  ])
  const grant = (target: string, scope: string, role: 'admin' | 'write' | 'read') => ({
    id: generateId(),
    userId: target,
    entityType: 'workspace',
    entityId: scope,
    permissionType: role,
  })
  await db.insert(permissions).values([
    grant(users.wsAdmin, workspaceIds.main, 'admin'),
    grant(users.wsOwner, workspaceIds.main, 'admin'),
    grant(users.billing, workspaceIds.main, 'admin'),
    grant(users.writer, workspaceIds.main, 'write'),
    grant(users.managed, workspaceIds.main, 'write'),
    grant(users.wsAdmin, workspaceIds.lastAdmin, 'admin'),
    grant(users.writer, workspaceIds.lastAdmin, 'write'),
    grant(users.memberWsUser, workspaceIds.memberWorkspace, 'admin'),
    /** A successor for its ownership, so only the member-workspace rule can refuse removing its member. */
    grant(users.billing, workspaceIds.memberWorkspace, 'admin'),
    grant(users.wsOwner, workspaceIds.retired, 'admin'),
    grant(users.writer, workspaceIds.retired, 'write'),
    grant(users.otherOwner, workspaceIds.otherOrg, 'admin'),
  ])
  await db.insert(apiKey).values([
    ...PERSONAL_KEY_HOLDERS.map((name) => ({
      id: generateId(),
      userId: users[name],
      name: 'Membership fixture',
      key: f.personalKeys[name],
      keyHash: hashApiKey(f.personalKeys[name]),
      type: 'personal',
    })),
    {
      id: generateId(),
      userId: users.wsAdmin,
      workspaceId: workspaceIds.main,
      createdBy: users.wsAdmin,
      name: 'Membership workspace fixture',
      key: f.workspaceKey,
      keyHash: hashApiKey(f.workspaceKey),
      type: 'workspace',
    },
  ])
  const organizationKey = (
    organizationId: string,
    name: string,
    value: string,
    scopes: OrganizationApiKeyScope[]
  ) => ({
    id: generateId(),
    organizationId,
    name,
    keyHash: hashApiKey(value),
    displayKey: 'sk-sim-org-...fixt',
    scopes,
  })
  await db
    .insert(organizationApiKey)
    .values([
      organizationKey(f.orgId, 'Access automation', f.orgKey, ['workspace-members:write']),
      organizationKey(f.orgId, 'Directory reader', f.unscopedOrgKey, ['org-members:read']),
      organizationKey(f.otherOrgId, 'Other automation', f.otherOrgKey, ['workspace-members:write']),
    ])
  await db.insert(scimConnection).values({
    id: f.scimConnectionId,
    organizationId: f.orgId,
    status: 'active',
    settings: { lockManualMembership: true },
  })
  await db.insert(scimUser).values({
    id: generateId(),
    connectionId: f.scimConnectionId,
    userId: users.managed,
    userName: emailOf('managed'),
    orderKey: users.managed,
    attributes: {
      userName: emailOf('managed'),
      active: true,
      displayName: 'Managed user',
      name: { formatted: 'Managed user' },
      emails: [{ value: emailOf('managed'), primary: true, type: 'work' }],
    },
  })
}

async function cleanup() {
  const userIds = Object.values(f.users)
  const workspaceIds = Object.values(f.workspaceIds)
  const organizationIds = [f.orgId, f.otherOrgId]
  await db.delete(auditLog).where(inArray(auditLog.workspaceId, workspaceIds))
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
  await deleteWorkspaceFixture(db, inArray(workspace.id, workspaceIds))
  await db.delete(scimConnection).where(eq(scimConnection.id, f.scimConnectionId))
  await db.delete(member).where(inArray(member.organizationId, organizationIds))
  await db.delete(organization).where(inArray(organization.id, organizationIds))
  await db.delete(userStats).where(inArray(userStats.userId, userIds))
  await db.delete(user).where(inArray(user.id, userIds))
}

describe('organization workspace membership against PostgreSQL', () => {
  beforeEach(async () => {
    f = newFixture()
    await seed()
  })

  afterEach(cleanup)

  afterAll(async () => {
    await db.$client.end()
  })

  it('adds an organization member with the key, sends no email, and audits the key and context', async () => {
    const context = {
      externalRef: 'REQ-4821',
      reason: 'Joining finance analytics',
      approvedBy: 'approver@example.com',
      evidence: ['https://example.com/requests/4821'],
    }
    const response = await call(f.orgKey, 'PUT', f.users.target, {
      body: { role: 'write', context },
    })

    expect(response).toMatchObject({
      status: 201,
      body: {
        data: {
          userId: f.users.target,
          email: emailOf('target'),
          role: 'write',
          isExternal: false,
        },
      },
    })
    expect(await roleOf(f.users.target)).toBe('write')
    const [entry] = await auditRows('member.added')
    expect(entry.actorId).toBeNull()
    expect(entry.actorName).toBe('Access automation')
    expect(entry.metadata).toMatchObject({
      organizationId: f.orgId,
      operation: 'workspaces.members.set',
      targetUserId: f.users.target,
      previousRole: null,
      newRole: 'write',
      outcome: 'added',
      requestContext: context,
    })
    const emails = await db
      .select({ payload: outboxEvent.payload })
      .from(outboxEvent)
      .where(eq(outboxEvent.eventType, DIRECT_GRANT_EMAIL))
    expect(
      emails.filter(
        (row) => (row.payload as { workspaceId?: string }).workspaceId === f.workspaceIds.main
      )
    ).toHaveLength(0)
  })

  it('answers a repeat with 200 and writes no second audit record', async () => {
    expect((await call(f.orgKey, 'PUT', f.users.target, { body: { role: 'read' } })).status).toBe(
      201
    )
    const repeat = await call(f.orgKey, 'PUT', f.users.target, { body: { role: 'read' } })

    expect(repeat).toMatchObject({ status: 200, body: { data: { role: 'read' } } })
    expect(await auditRows('member.added')).toHaveLength(1)
    expect(await auditRows('member.role_changed')).toHaveLength(0)
  })

  it('changes an existing role and audits the transition', async () => {
    const response = await call(f.orgKey, 'PUT', f.users.writer, { body: { role: 'admin' } })

    expect(response).toMatchObject({ status: 200, body: { data: { role: 'admin' } } })
    expect(await roleOf(f.users.writer)).toBe('admin')
    const [entry] = await auditRows('member.role_changed')
    expect(entry.metadata).toMatchObject({
      previousRole: 'write',
      newRole: 'admin',
      outcome: 'changed',
    })
  })

  it('refuses a key without the scope, and answers another organization’s workspace like an unknown one', async () => {
    const unscoped = await call(f.unscopedOrgKey, 'PUT', f.users.target, {
      body: { role: 'write' },
    })
    const foreign = await call(f.otherOrgKey, 'PUT', f.users.target, { body: { role: 'write' } })
    const unknown = await call(f.otherOrgKey, 'PUT', f.users.target, {
      workspace: generateId(),
      body: { role: 'write' },
    })

    expect(unscoped.status).toBe(404)
    expect(foreign).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'Workspace not found' } },
    })
    expect(unknown).toEqual(foreign)
    expect((await call(f.unscopedOrgKey, 'DELETE', f.users.writer)).status).toBe(404)
    expect((await call(f.otherOrgKey, 'DELETE', f.users.writer)).status).toBe(404)
    expect(await roleOf(f.users.target)).toBeNull()
    expect(await roleOf(f.users.writer)).toBe('write')
  })

  it('answers a target outside the organization and an unknown user with the same 404', async () => {
    const outsider = await call(f.orgKey, 'PUT', f.users.outsider, { body: { role: 'write' } })
    const unknown = await call(f.orgKey, 'PUT', generateId(), { body: { role: 'write' } })

    expect(outsider).toEqual({
      status: 404,
      body: { error: { code: 'NOT_FOUND', message: 'User is not a member of this organization' } },
    })
    expect(unknown).toEqual(outsider)
    expect(await roleOf(f.users.outsider)).toBeNull()
  })

  it('lets an organization admin’s personal key add a member', async () => {
    const response = await call(f.personalKeys.orgAdmin, 'PUT', f.users.target, {
      body: { role: 'read' },
    })

    expect(response.status).toBe(201)
    const [entry] = await auditRows('member.added')
    expect(entry.actorId).toBe(f.users.orgAdmin)
  })

  it('refuses a workspace admin who is not an organization admin, and a workspace key', async () => {
    const workspaceAdmin = await call(f.personalKeys.wsAdmin, 'PUT', f.users.target, {
      body: { role: 'read' },
    })
    const workspaceKey = await call(f.workspaceKey, 'PUT', f.users.target, {
      body: { role: 'read' },
    })

    expect(workspaceAdmin).toMatchObject({
      status: 403,
      body: { error: { details: { code: 'ORGANIZATION_ADMIN_REQUIRED' } } },
    })
    expect(workspaceKey).toMatchObject({
      status: 403,
      body: { error: { details: { code: 'WORKSPACE_KEY_OPERATION_NOT_PERMITTED' } } },
    })
    expect(await roleOf(f.users.target)).toBeNull()
  })

  it('refuses removing an admin while a concurrent writer lowers the other one', async () => {
    const scope = f.workspaceIds.lastAdmin
    await db
      .update(permissions)
      .set({ permissionType: 'admin' })
      .where(and(eq(permissions.entityId, scope), eq(permissions.userId, f.users.writer)))

    let blockerPid!: number
    let holding!: () => void
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      holding = resolve
    })
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    /** Lowers `wsAdmin` under the workspace row lock, as the role editor and PUT do, and waits. */
    const demotion = db.transaction(async (tx) => {
      const [backend] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
      blockerPid = backend.pid
      await tx
        .select({ id: workspace.id })
        .from(workspace)
        .where(eq(workspace.id, scope))
        .for('update')
      await tx
        .update(permissions)
        .set({ permissionType: 'write' })
        .where(and(eq(permissions.entityId, scope), eq(permissions.userId, f.users.wsAdmin)))
      holding()
      await released
    })
    await held
    const removal = call(f.orgKey, 'DELETE', f.users.writer, { workspace: scope })
    try {
      await vi.waitFor(
        async () => {
          const [waiting] = await db.execute<{ pid: number }>(sql`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database()
              AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))
          `)
          expect(waiting).toBeDefined()
        },
        { timeout: 5_000, interval: 25 }
      )
    } finally {
      release()
      await demotion
    }

    const response = await removal
    expect(response.status).toBe(400)
    expect(response.body.error.message).toMatch(/last admin/)
    expect(await roleOf(f.users.writer, scope)).toBe('admin')
  }, 30_000)

  it('refuses a key’s removal when the workspace moves to another organization mid-request', async () => {
    const scope = f.workspaceIds.main
    const [{ projectId: originalProjectId }] = await db
      .select({ projectId: workspace.projectId })
      .from(workspace)
      .where(eq(workspace.id, scope))
    /** A workspace and its Project share an organization, so the move takes it to a Project there. */
    const destinationProjectId = generateId()
    await db.insert(project).values({
      id: destinationProjectId,
      name: 'Destination project',
      ownerId: f.users.otherOwner,
      organizationId: f.otherOrgId,
    })
    let blockerPid!: number
    let holding!: () => void
    let release!: () => void
    const held = new Promise<void>((resolve) => {
      holding = resolve
    })
    const released = new Promise<void>((resolve) => {
      release = resolve
    })
    /** Moves the workspace to the other organization under its row lock, and waits. */
    const move = db.transaction(async (tx) => {
      const [backend] = await tx.execute<{ pid: number }>(sql`select pg_backend_pid() as pid`)
      blockerPid = backend.pid
      await tx
        .select({ id: workspace.id })
        .from(workspace)
        .where(eq(workspace.id, scope))
        .for('update')
      await tx
        .update(workspace)
        .set({ organizationId: f.otherOrgId, projectId: destinationProjectId })
        .where(eq(workspace.id, scope))
      holding()
      await released
    })
    await held
    const removal = call(f.orgKey, 'DELETE', f.users.writer, { workspace: scope })
    try {
      await vi.waitFor(
        async () => {
          const [waiting] = await db.execute<{ pid: number }>(sql`
            SELECT pid FROM pg_stat_activity
            WHERE datname = current_database()
              AND ${blockerPid}::int = ANY(pg_blocking_pids(pid))
          `)
          expect(waiting).toBeDefined()
        },
        { timeout: 5_000, interval: 25 }
      )
    } finally {
      release()
      await move
    }

    try {
      expect(await removal).toEqual({
        status: 404,
        body: { error: { code: 'NOT_FOUND', message: 'Workspace not found' } },
      })
      expect(await roleOf(f.users.writer, scope)).toBe('write')
    } finally {
      /** Back where the fixture's cleanup expects it. */
      await db
        .update(workspace)
        .set({ organizationId: f.orgId, projectId: originalProjectId })
        .where(eq(workspace.id, scope))
      await db.delete(project).where(eq(project.id, destinationProjectId))
    }
  }, 30_000)

  it('lets the role editor keep the last explicit admin too', async () => {
    const response = await call(f.personalKeys.orgAdmin, 'PATCH', f.users.wsAdmin, {
      workspace: f.workspaceIds.lastAdmin,
      body: { role: 'read' },
    })

    expect(response.status).toBe(400)
    expect(response.body.error.message).toMatch(/last admin/)
    expect(await roleOf(f.users.wsAdmin, f.workspaceIds.lastAdmin)).toBe('admin')
  })

  it('lets the role editor hand Admin over in one batch, judged on the batch’s end state', async () => {
    const scope = f.workspaceIds.lastAdmin
    const principal = {
      kind: 'session' as const,
      userId: f.users.orgAdmin,
      sessionId: generateId(),
    }
    const demoteOnly = updateWorkspacePermissions.execute({
      principal,
      input: { workspaceId: scope, updates: [{ userId: f.users.wsAdmin, permissions: 'write' }] },
    })
    await expect(demoteOnly).rejects.toThrow(/last admin/)
    expect(await roleOf(f.users.wsAdmin, scope)).toBe('admin')

    await updateWorkspacePermissions.execute({
      principal,
      input: {
        workspaceId: scope,
        updates: [
          { userId: f.users.wsAdmin, permissions: 'write' },
          { userId: f.users.writer, permissions: 'admin' },
        ],
      },
    })
    expect(await roleOf(f.users.wsAdmin, scope)).toBe('write')
    expect(await roleOf(f.users.writer, scope)).toBe('admin')
  })

  it('answers an organization admin set to Admin as unchanged, and refuses a lower role', async () => {
    const admin = await call(f.orgKey, 'PUT', f.users.orgAdmin, { body: { role: 'admin' } })
    const lower = await call(f.orgKey, 'PUT', f.users.orgAdmin, { body: { role: 'read' } })

    expect(admin).toMatchObject({ status: 200, body: { data: { role: 'admin' } } })
    expect(lower.status).toBe(400)
    expect(await roleOf(f.users.orgAdmin)).toBeNull()
    expect(await auditRows('member.added')).toHaveLength(0)
  })

  it('refuses lowering the last explicit admin, on both methods', async () => {
    const lower = await call(f.orgKey, 'PUT', f.users.wsAdmin, {
      workspace: f.workspaceIds.lastAdmin,
      body: { role: 'write' },
    })
    const remove = await call(f.orgKey, 'DELETE', f.users.wsAdmin, {
      workspace: f.workspaceIds.lastAdmin,
    })

    for (const response of [lower, remove]) {
      expect(response.status).toBe(400)
      expect(response.body.error.message).toMatch(/last admin/)
    }
    expect(await roleOf(f.users.wsAdmin, f.workspaceIds.lastAdmin)).toBe('admin')
  })

  it('keeps Admin for the owner, the billing account, and organization admins', async () => {
    for (const target of [f.users.wsOwner, f.users.billing, f.users.orgAdmin]) {
      const response = await call(f.orgKey, 'PUT', target, { body: { role: 'read' } })
      expect(response.status).toBe(400)
    }
    expect(await roleOf(f.users.wsOwner)).toBe('admin')
    expect(await roleOf(f.users.billing)).toBe('admin')
    expect(await roleOf(f.users.orgAdmin)).toBeNull()
  })

  it('refuses changing access a locked directory mapping manages, but answers a repeat of it', async () => {
    const group = await insertScimGroup(db, {
      connectionId: f.scimConnectionId,
      displayName: 'Mapped group',
    })
    await db.insert(scimGroupMapping).values({
      id: generateId(),
      groupId: group.id,
      targetKind: 'workspace',
      workspaceId: f.workspaceIds.main,
      permissionType: 'write',
    })
    const [managed] = await db
      .select({ id: scimUser.id })
      .from(scimUser)
      .where(eq(scimUser.userId, f.users.managed))
    await addGroupMembers(db, { groupId: group.id, scimUserIds: [managed.id] })

    const change = await call(f.orgKey, 'PUT', f.users.managed, { body: { role: 'read' } })
    const repeat = await call(f.orgKey, 'PUT', f.users.managed, { body: { role: 'write' } })

    expect(change).toMatchObject({
      status: 403,
      body: { error: { details: { code: 'SCIM_MANAGED_MEMBERSHIP' } } },
    })
    expect(repeat).toMatchObject({ status: 200, body: { data: { role: 'write' } } })
    expect(await roleOf(f.users.managed)).toBe('write')
    expect(await auditRows('member.role_changed')).toHaveLength(0)
  })

  it('refuses a retired workspace with 403, an archived one with 404, and a member workspace with 409', async () => {
    const retired = await call(f.orgKey, 'PUT', f.users.target, {
      workspace: f.workspaceIds.retired,
      body: { role: 'read' },
    })
    const archived = await call(f.orgKey, 'PUT', f.users.target, {
      workspace: f.workspaceIds.archived,
      body: { role: 'read' },
    })
    const memberWorkspace = await call(f.orgKey, 'PUT', f.users.target, {
      workspace: f.workspaceIds.memberWorkspace,
      body: { role: 'read' },
    })
    const memberWorkspaceRemoval = await call(f.orgKey, 'DELETE', f.users.memberWsUser, {
      workspace: f.workspaceIds.memberWorkspace,
    })

    expect(retired).toMatchObject({
      status: 403,
      body: { error: { details: { code: 'WORKSPACE_RETIRED' } } },
    })
    expect(archived.status).toBe(404)
    expect(memberWorkspace.status).toBe(409)
    expect(memberWorkspaceRemoval.status).toBe(409)
    expect(await roleOf(f.users.target, f.workspaceIds.retired)).toBeNull()
    expect(await roleOf(f.users.target, f.workspaceIds.memberWorkspace)).toBeNull()
    expect(await roleOf(f.users.memberWsUser, f.workspaceIds.memberWorkspace)).toBe('admin')
  })

  it('withdraws this workspace from the target’s pending invitations', async () => {
    const invitationId = generateId()
    const otherWorkspaceGrant = generateId()
    await db.insert(invitation).values({
      id: invitationId,
      kind: 'workspace',
      email: emailOf('target'),
      inviterId: f.users.orgOwner,
      organizationId: f.orgId,
      role: 'member',
      status: 'pending',
      token: generateShortId(32),
      expiresAt: new Date(Date.now() + 24 * 60 * 60 * 1000),
    })
    await db.insert(invitationWorkspaceGrant).values([
      {
        id: generateId(),
        invitationId,
        workspaceId: f.workspaceIds.main,
        permission: 'admin',
      },
      {
        id: otherWorkspaceGrant,
        invitationId,
        workspaceId: f.workspaceIds.lastAdmin,
        permission: 'read',
      },
    ])

    expect((await call(f.orgKey, 'PUT', f.users.target, { body: { role: 'read' } })).status).toBe(
      201
    )

    const grants = await db
      .select({ id: invitationWorkspaceGrant.id })
      .from(invitationWorkspaceGrant)
      .where(eq(invitationWorkspaceGrant.invitationId, invitationId))
    expect(grants).toEqual([{ id: otherWorkspaceGrant }])
  })

  it('persists nothing when the caller’s own transaction fails after setting access', async () => {
    const failure = new Error('caller failed after setting access')
    await expect(
      db.transaction(async (tx) => {
        const locks = await acquireWorkspaceMembershipLocks(tx, {
          workspaceId: f.workspaceIds.main,
          organizationId: f.orgId,
          userId: f.users.target,
        })
        const result = await setWorkspaceMembershipTx(tx, locks, {
          workspaceId: f.workspaceIds.main,
          organizationId: f.orgId,
          userId: f.users.target,
          role: 'write',
          mode: 'set',
          actor: {
            kind: 'organization_api_key',
            organizationId: f.orgId,
            keyId: generateId(),
            keyName: 'Access automation',
          },
          audit: {
            operation: workspaceMemberOperations.set,
            principal: {
              kind: 'organization_api_key',
              organizationId: f.orgId,
              keyId: generateId(),
              keyName: 'Access automation',
              scopes: ['workspace-members:write'],
            },
          },
        })
        expect(result.outcome).toBe('added')
        throw failure
      })
    ).rejects.toBe(failure)

    expect(await roleOf(f.users.target)).toBeNull()
    expect(await auditRows('member.added')).toHaveLength(0)
  })

  it('removes a member with the key, auditing no person and the request context', async () => {
    const context = { externalRef: 'REQ-4822', reason: 'Left the project' }
    const response = await call(f.orgKey, 'DELETE', f.users.writer, { body: { context } })

    expect(response).toMatchObject({
      status: 200,
      body: { data: { userId: f.users.writer, deleted: true } },
    })
    expect(await roleOf(f.users.writer)).toBeNull()
    const [entry] = await awaitAudit('member.removed', 1)
    expect(entry.actorId).toBeNull()
    expect(entry.actorName).toBe('Access automation')
    expect(entry.metadata).toMatchObject({
      removedUserId: f.users.writer,
      selfRemoval: false,
      requestContext: context,
    })
  })

  it('removes a member from a retired workspace with the key', async () => {
    const response = await call(f.orgKey, 'DELETE', f.users.writer, {
      workspace: f.workspaceIds.retired,
    })

    expect(response.status).toBe(200)
    expect(await roleOf(f.users.writer, f.workspaceIds.retired)).toBeNull()
  })

  it('keeps PATCH closed to organization keys', async () => {
    const response = await call(f.orgKey, 'PATCH', f.users.writer, { body: { role: 'read' } })

    expect(response.status).toBe(404)
    expect(await roleOf(f.users.writer)).toBe('write')
  })
})
