/** Permission groups restrict an organization's members, never its owners and admins. */

import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  invitation,
  invitationWorkspaceGrant,
  member,
  organization,
  permissionGroup,
  permissionGroupWorkspace,
  permissions,
  project,
  user,
  workflow,
  workspace,
} from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { createDelegatedPrincipal } from '@sim/testing/factories/principal.factory'
import { envFlagsMock, envFlagsMockFns } from '@sim/testing/mocks/env-flags.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/core/config/env-flags', () => ({ ...envFlagsMock, isAccessControlEnabled: true }))

import { readEffectiveAccess } from '@/lib/access-grants/effective-access'
import { withWorkspaceInvocationScope } from '@/lib/core/application/workspace-invocation-scope'
import { resendWorkspaceInvitation } from '@/lib/invitations/application/manage-invitation'
import { sendInvitationBatch } from '@/lib/invitations/application/send-invitation-batch'
import { createScopedCliTransport } from '@/lib/mothership/agent-cli/scoped-transport'
import { NO_SECRET_AUTHORITY } from '@/lib/mothership/secret-mount-policy'
import { readUserPermissionConfig } from '@/lib/permission-groups/application/read-user-config'
import {
  getEntitledOrganizationPermissionConfig,
  getUserPermissionConfig,
  getUserPermissionConfigForOrganization,
  resolvePersonalKeyAccess,
  resolveUserPermissionConfigsForWorkspaces,
  resolveVerifiedUserAccessControlContext,
} from '@/lib/permission-groups/resolve.server'
import { updateWorkflowPublicApi } from '@/lib/workflows/application/update-workflow-deployment-settings'
import { createWorkspace } from '@/lib/workspaces/create'
import {
  getWorkspaceCreationPolicy,
  WorkspaceCreationCapabilityWithheldError,
} from '@/lib/workspaces/policy'
import '@/app/api/v2/workspaces/[workspaceId]/invitations/route'

const ORIGIN = 'http://localhost:3000'
const organizationId = generateId()
const otherOrganizationId = generateId()
const workspaceId = generateId()
const ownerId = generateId()
const adminId = generateId()
/** Administers the workspace, but is only a member of its organization. */
const workspaceAdminId = generateId()
/** Administers the workspace, and is an admin of a different organization. */
const foreignAdminId = generateId()
const userIds = [ownerId, adminId, workspaceAdminId, foreignAdminId]
const fixtureDomain = `${generateId()}.exemption.test`

const DEFAULT_RESTRICTIONS = {
  disableInvitations: true,
  disableWorkspaceCreation: true,
  hideApiKeysTab: true,
}
/** One rule of each shape a group holds: a capability, an allowlist and a denylist. */
const WORKSPACE_RESTRICTIONS = {
  disableInvitations: true,
  disablePublicApi: true,
  hideSecretsTab: true,
  allowedModelProviders: ['openai'],
  deniedTools: ['slack_message'],
}

/** Every way a person's config is resolved, for the workspace and for the organization. */
async function resolveEverywhere(userId: string, grants: boolean) {
  const [context, looked, batch] = await Promise.all([
    resolveVerifiedUserAccessControlContext(userId, workspaceId, organizationId, { grants }),
    getUserPermissionConfig(userId, workspaceId, { grants }),
    resolveUserPermissionConfigsForWorkspaces(userId, organizationId, [workspaceId], { grants }),
  ])
  const actingUserId = grants ? userId : null
  const organizationConfigs = await Promise.all([
    getUserPermissionConfigForOrganization(organizationId, actingUserId),
    db.transaction((tx) =>
      getEntitledOrganizationPermissionConfig(organizationId, actingUserId, tx)
    ),
  ])
  return {
    group: context.permissionGroup?.name ?? null,
    workspaceConfigs: [context.config, looked, batch.get(workspaceId)],
    organizationConfigs,
  }
}

const session = (userId: string): SessionPrincipal => ({
  kind: 'session',
  userId,
  sessionId: generateId(),
})
const invitee = () => `${generateId()}@${fixtureDomain}`

function inviteFromChat(userId: string, email: string) {
  const transport = createScopedCliTransport(ORIGIN, {
    userId,
    workspaceId,
    chatId: generateId(),
    secretAuthority: { ...NO_SECRET_AUTHORITY, userIsActing: true },
  })
  return withWorkspaceInvocationScope({ workspaceId, organizationId }, () =>
    transport(`${ORIGIN}/api/v2/workspaces/${workspaceId}/invitations`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ emails: [email], permission: 'write', membership: 'member' }),
    })
  )
}

async function insertPendingWorkspaceInvitation() {
  const id = generateId()
  const now = new Date()
  await db.insert(invitation).values({
    id,
    kind: 'workspace',
    email: invitee(),
    inviterId: ownerId,
    organizationId,
    membershipIntent: 'internal',
    role: 'member',
    status: 'pending',
    token: generateId(),
    expiresAt: new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000),
    createdAt: now,
    updatedAt: now,
  })
  await db.insert(invitationWorkspaceGrant).values({
    id: generateId(),
    invitationId: id,
    workspaceId,
    permission: 'read',
    createdAt: now,
    updatedAt: now,
  })
  return id
}

describe('organization admins under a group that restricts members', () => {
  beforeAll(async () => {
    const now = new Date()
    await db.insert(user).values(
      userIds.map((id) => ({
        id,
        name: 'Exemption fixture',
        email: `${id}@${fixtureDomain}`,
        emailVerified: true,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(organization).values(
      [organizationId, otherOrganizationId].map((id) => ({
        id,
        name: 'Exemption fixture',
        slug: id,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db.insert(member).values(
      [
        { userId: ownerId, organizationId, role: 'owner' },
        { userId: adminId, organizationId, role: 'admin' },
        { userId: workspaceAdminId, organizationId, role: 'member' },
        { userId: foreignAdminId, organizationId: otherOrganizationId, role: 'owner' },
      ].map((row) => ({ ...row, id: generateId(), createdAt: now }))
    )
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Exemption fixture',
      ownerId,
      billedAccountUserId: ownerId,
      organizationId,
      workspaceMode: 'organization',
    })
    await db.insert(permissions).values(
      [ownerId, workspaceAdminId, foreignAdminId].map((userId) => ({
        id: generateId(),
        userId,
        entityType: 'workspace',
        entityId: workspaceId,
        permissionType: 'admin' as const,
      }))
    )
    const workspaceGroupId = generateId()
    await db.insert(permissionGroup).values([
      {
        id: generateId(),
        organizationId,
        name: 'Everyone',
        createdBy: ownerId,
        isDefault: true,
        config: DEFAULT_RESTRICTIONS,
      },
      {
        id: workspaceGroupId,
        organizationId,
        name: 'Workspace',
        createdBy: ownerId,
        config: WORKSPACE_RESTRICTIONS,
      },
    ])
    await db.insert(permissionGroupWorkspace).values({
      id: generateId(),
      permissionGroupId: workspaceGroupId,
      workspaceId,
      organizationId,
    })
  })

  afterAll(async () => {
    await db.delete(invitation).where(eq(invitation.organizationId, organizationId))
    await deleteWorkspaceFixture(db, inArray(workspace.ownerId, userIds))
    await db.delete(project).where(inArray(project.ownerId, userIds))
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId]))
    await db.delete(user).where(inArray(user.id, userIds))
  })

  it.each([
    ['owner', ownerId],
    ['admin', adminId],
  ])('leaves an organization %s unrestricted wherever a config is resolved', async (_, userId) => {
    expect(await resolveEverywhere(userId, true)).toEqual({
      group: null,
      workspaceConfigs: [null, null, null],
      organizationConfigs: [null, null],
    })
    expect(await resolvePersonalKeyAccess(userId, organizationId)).toEqual({
      config: null,
      searchApiGranted: true,
      generalScopesGranted: true,
    })
    expect(
      await readUserPermissionConfig.execute({ principal: session(userId), input: { workspaceId } })
    ).toMatchObject({ permissionGroupId: null, config: null, entitled: true, isOrgAdmin: true })
    const access = await readEffectiveAccess(organizationId, userId, workspaceId)
    expect(access.group).toBeNull()
    expect(access.settings.find(({ key }) => key === 'hideSecretsTab')).toMatchObject({
      value: false,
      source: 'none',
    })
    expect(access.settings.find(({ key }) => key === 'allowSearchApi')).toMatchObject({
      value: true,
    })
  })

  it.each([
    ['only a member of the organization', workspaceAdminId],
    ['an admin of a different organization', foreignAdminId],
  ])('governs a workspace admin who is %s', async (_, userId) => {
    const { group, workspaceConfigs, organizationConfigs } = await resolveEverywhere(userId, true)
    expect(group).toBe('Workspace')
    for (const config of workspaceConfigs) expect(config).toMatchObject(WORKSPACE_RESTRICTIONS)
    for (const config of organizationConfigs) expect(config).toMatchObject(DEFAULT_RESTRICTIONS)
    expect(await resolvePersonalKeyAccess(userId, organizationId)).toMatchObject({
      searchApiGranted: false,
      generalScopesGranted: false,
    })
    expect(
      await readUserPermissionConfig.execute({ principal: session(userId), input: { workspaceId } })
    ).toMatchObject({ groupName: 'Workspace', config: WORKSPACE_RESTRICTIONS })
  })

  it('governs a run that is not the admin acting, though it runs as them', async () => {
    const { group, workspaceConfigs, organizationConfigs } = await resolveEverywhere(adminId, false)
    expect(group).toBe('Workspace')
    for (const config of workspaceConfigs) expect(config).toMatchObject(WORKSPACE_RESTRICTIONS)
    for (const config of organizationConfigs) expect(config).toMatchObject(DEFAULT_RESTRICTIONS)
  })

  it('lets an admin turn on public API from Chat, but not a turn nobody started as them', async () => {
    const workflowId = generateId()
    await db.insert(workflow).values({
      id: workflowId,
      userId: ownerId,
      workspaceId,
      name: 'Exemption fixture',
      lastSynced: new Date(),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const enable = (userIsActing: boolean) =>
      updateWorkflowPublicApi.execute({
        principal: createDelegatedPrincipal({
          subjectUserId: adminId,
          userIsActing,
          workspaceId,
          audience: 'sim:workflows',
          issuedAt: new Date(),
          expiresAt: new Date(Date.now() + 60_000),
        }),
        input: { workflowId, isPublicApi: true },
      })
    await expect(enable(false)).rejects.toMatchObject({ detailCode: 'PUBLIC_SHARING_NOT_ALLOWED' })
    expect(await enable(true)).toMatchObject({ isPublicApi: true })
  })

  it('holds an admin to the deployment allowlist, which is not a permission group', async () => {
    envFlagsMockFns.getAllowedIntegrationsFromEnv.mockReturnValue(['slack'])
    try {
      const { workspaceConfigs, organizationConfigs } = await resolveEverywhere(adminId, true)
      const [expected] = workspaceConfigs
      expect(expected?.allowedIntegrations).toHaveLength(1)
      expect(expected).toMatchObject({ hideSecretsTab: false, allowedModelProviders: null })
      for (const config of [...workspaceConfigs, ...organizationConfigs])
        expect(config).toEqual(expected)
    } finally {
      envFlagsMockFns.getAllowedIntegrationsFromEnv.mockReturnValue(null)
    }
  })

  it.each([
    ['owner', ownerId],
    ['admin', adminId],
  ])('lets an organization %s invite to a workspace and to the organization', async (_, userId) => {
    const fromChat = invitee()
    const response = await inviteFromChat(userId, fromChat)
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ data: { successful: [fromChat], failed: [] } })

    const toWorkspace = invitee()
    expect(
      await sendInvitationBatch.execute({
        principal: session(userId),
        input: { workspaceIds: [workspaceId], emails: [toWorkspace], permission: 'read' },
      })
    ).toMatchObject({ successful: [toWorkspace], failed: [] })

    const toOrganization = invitee()
    expect(
      await sendInvitationBatch.execute({
        principal: session(userId),
        input: { workspaceIds: [], organizationId, emails: [toOrganization] },
      })
    ).toMatchObject({ successful: [toOrganization], failed: [] })
  })

  it('lets an organization admin resend an invitation', async () => {
    const invitationId = await insertPendingWorkspaceInvitation()
    await expect(
      resendWorkspaceInvitation.execute({
        principal: session(adminId),
        input: { invitationId, workspaceId },
      })
    ).resolves.toEqual({ success: true })
  })

  it.each([
    ['only a member of the organization', workspaceAdminId],
    ['an admin of a different organization', foreignAdminId],
  ])('refuses a workspace admin who is %s', async (_, userId) => {
    const email = invitee()
    expect((await inviteFromChat(userId, email)).status).toBe(403)
    await expect(
      sendInvitationBatch.execute({
        principal: session(userId),
        input: { workspaceIds: [workspaceId], emails: [email], permission: 'read' },
      })
    ).rejects.toThrow('Invitations are not allowed based on your permission group')
    const invitationId = await insertPendingWorkspaceInvitation()
    await expect(
      resendWorkspaceInvitation.execute({
        principal: session(userId),
        input: { invitationId, workspaceId },
      })
    ).rejects.toThrow(
      "Sending invitations is not available under your organization's permission group"
    )
    expect(await db.select().from(invitation).where(eq(invitation.email, email))).toEqual([])
  })

  it('creates an organization workspace for an admin and refuses a member', async () => {
    const policy = await getWorkspaceCreationPolicy({ userId: adminId })
    expect(policy).toMatchObject({ canCreate: true, organizationId })
    const created = await createWorkspace({ ...policy, userId: adminId, name: 'Admin workspace' })
    expect(created.organizationId).toBe(organizationId)

    expect(await getWorkspaceCreationPolicy({ userId: workspaceAdminId })).toMatchObject({
      canCreate: false,
      blockedReasonCode: 'permission-group-denied',
    })
    await expect(
      createWorkspace({ ...policy, userId: workspaceAdminId, name: 'Member workspace' })
    ).rejects.toBeInstanceOf(WorkspaceCreationCapabilityWithheldError)
  })

  it('creates a personal workspace for an organization admin and refuses a member', async () => {
    const policy = await getWorkspaceCreationPolicy({ userId: adminId, pinOrganization: true })
    expect(policy).toMatchObject({ canCreate: true, workspaceMode: 'personal' })
    const created = await createWorkspace({ ...policy, userId: adminId, name: 'Admin personal' })
    expect(created.organizationId).toBeNull()

    expect(
      await getWorkspaceCreationPolicy({ userId: workspaceAdminId, pinOrganization: true })
    ).toMatchObject({ canCreate: false, blockedReasonCode: 'permission-group-denied' })
    await expect(
      createWorkspace({
        ...policy,
        userId: workspaceAdminId,
        billedAccountUserId: workspaceAdminId,
        name: 'Member personal',
      })
    ).rejects.toBeInstanceOf(WorkspaceCreationCapabilityWithheldError)
    expect(
      await db.select().from(workspace).where(eq(workspace.ownerId, workspaceAdminId))
    ).toEqual([])
  })
})
