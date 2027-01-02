/** Permission groups restrict an organization's members, never its owners and admins. */

import type { SessionPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import {
  auditLog,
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
import { sha256Base64Url } from '@sim/security/hash'
import { createMockRequest } from '@sim/testing'
import {
  createDelegatedPrincipal,
  createPersonalApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { authMock, authMockFns } from '@sim/testing/mocks/auth.mock'
import { envFlagsMock, envFlagsMockFns } from '@sim/testing/mocks/env-flags.mock'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { toRecord } from '@sim/utils/object'
import { and, eq, inArray } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = 'exemption-integration-client'
  process.env.GOOGLE_CLIENT_SECRET = 'exemption-integration-secret'
})
vi.mock('@/lib/core/config/env-flags', () => ({
  ...envFlagsMock,
  isAccessControlEnabled: true,
  isCredentialGroupsEnabled: true,
  isForkingEnabled: true,
}))
vi.mock('@/lib/auth', () => authMock)

import { readEffectiveAccess } from '@/lib/access-grants/effective-access'
import { personalKeyScopesRefusal } from '@/lib/api-key/application/personal-key-scopes'
import { loadAssistantIntegrationTools } from '@/lib/assistant-actions/catalog'
import { isPageRead } from '@/lib/core/application/audited-caller'
import { markCopilotWorkspaceInvocation } from '@/lib/core/application/copilot-workspace-invocation'
import { withExemptionAudit } from '@/lib/core/application/exemption-audit'
import { requireOrganizationSubjectMembership } from '@/lib/core/application/organization-authorization'
import { withWorkspaceInvocationScope } from '@/lib/core/application/workspace-invocation-scope'
import { resendWorkspaceInvitation } from '@/lib/invitations/application/manage-invitation'
import { sendInvitationBatch } from '@/lib/invitations/application/send-invitation-batch'
import { logOperations } from '@/lib/logs/application/operations'
import { createScopedCliTransport } from '@/lib/mothership/agent-cli/scoped-transport'
import {
  createCopilotChatPrincipal,
  createTrustedOrganizationCopilotPrincipal,
} from '@/lib/mothership/auth/application-delegation'
import { openableConversationModes } from '@/lib/mothership/chat/openable-modes'
import {
  authorizeOrganizationChat,
  createOrganizationChat,
} from '@/lib/mothership/chat/organization-chats'
import { NO_SECRET_AUTHORITY } from '@/lib/mothership/secret-mount-policy'
import { readUserPermissionConfig } from '@/lib/permission-groups/application/read-user-config'
import {
  isCapabilityRefused,
  isWorkspaceCapabilityWithheld,
} from '@/lib/permission-groups/capability-assertions'
import { resolvePermissionGroupAccess } from '@/lib/permission-groups/config-scope.server'
import { recordExemptionUse, withNamedAttempt } from '@/lib/permission-groups/exemption-audit'
import { withExemptionListener } from '@/lib/permission-groups/exemption-use.server'
import {
  getEntitledOrganizationPermissionConfig,
  getUserPermissionConfig,
  getUserPermissionConfigForOrganization,
  resolvePersonalKeyAccess,
  resolveUserPermissionConfigsForWorkspaces,
  resolveVerifiedUserAccessControlContext,
} from '@/lib/permission-groups/resolve.server'
import { updateCurrentUserPreferences } from '@/lib/users/application/preferences'
import { getCurrentUserSettingsUseCase } from '@/lib/users/application/read-current-user'
import { previewWorkflowImport } from '@/lib/workflows/application/mapped-import'
import { workflowOperations } from '@/lib/workflows/application/operations'
import { updateWorkflowPublicApi } from '@/lib/workflows/application/update-workflow-deployment-settings'
import { findWithheldBlockType } from '@/lib/workflows/persistence/block-access-guard'
import { organizationWorkspaceOperations } from '@/lib/workspaces/application/organization-operations'
import { createWorkspace } from '@/lib/workspaces/create'
import { listWorkspacesForViewer } from '@/lib/workspaces/list'
import {
  getWorkspaceCreationPolicy,
  WorkspaceCreationCapabilityWithheldError,
} from '@/lib/workspaces/policy'
import '@/app/api/v2/workspaces/[workspaceId]/invitations/route'
import { POST as approveCliSignIn } from '@/app/api/cli/auth/approve/route'
import { POST as pollCliSignIn } from '@/app/api/cli/auth/poll/route'
import { GET as listWorkspaces } from '@/app/api/workspaces/route'
import { approveSearchIntegration } from '@/ee/sim-search/application/search-integrations'
import { previewWorkspaceFork } from '@/ee/workspace-forking/application/create-and-sync'
import { DAGExecutor } from '@/executor/execution/executor'
import type { SerializedWorkflow } from '@/serializer/types'
import { executeTool } from '@/tools'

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
/** Acts in one test only, so its audit entries are that test's alone. */
const soloAdminIds = [generateId(), generateId(), generateId(), generateId(), generateId()] as const
/** Owns an organization with no workspaces, whose default group withholds creating one. */
const emptyOrganizationId = generateId()
const emptyOrganizationOwnerId = generateId()
const userIds = [
  ownerId,
  adminId,
  workspaceAdminId,
  foreignAdminId,
  emptyOrganizationOwnerId,
  ...soloAdminIds,
]
const workspaceGroupId = generateId()
const fixtureDomain = `${generateId()}.exemption.test`

const DEFAULT_RESTRICTIONS = {
  disableInvitations: true,
  disableWorkspaceCreation: true,
  hideApiKeysTab: true,
  hideIntegrationsTab: true,
  disableBrowserTelemetry: true,
}
/** One rule of each shape a group holds: a capability, an allowlist and a denylist. */
const WORKSPACE_RESTRICTIONS = {
  disableInvitations: true,
  disablePublicApi: true,
  hideSecretsTab: true,
  allowedModelProviders: ['openai'],
  deniedTools: ['slack_message'],
  allowedIntegrations: ['slack_v2'],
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
/** The context a route with no path parameters is called with. */
const NO_PARAMS = { params: Promise.resolve({}) }
/** Signs `userId` in for the next route that reads the session. */
const signIn = (userId: string) =>
  authMockFns.mockGetSession.mockResolvedValueOnce({
    user: { id: userId, name: 'Exemption fixture' },
    session: { id: generateId() },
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

/** What `actorId` used their exemption for, by the restriction, as the audit log lists it. */
async function exemptionEntries(actorId: string, restriction: string) {
  const rows = await allExemptionEntries(actorId)
  return rows.filter(({ metadata }) => toRecord(metadata).restriction === restriction)
}

function allExemptionEntries(actorId: string) {
  return db
    .select()
    .from(auditLog)
    .where(and(eq(auditLog.actorId, actorId), eq(auditLog.action, 'access.exemption_used')))
}

/** Start, then an API block whose input cannot resolve, so the run stops before any request. */
const RUN_FIXTURE: SerializedWorkflow = {
  version: '1',
  blocks: [
    {
      id: 'start',
      position: { x: 0, y: 0 },
      config: { tool: 'start_trigger', params: {} },
      inputs: {},
      outputs: {},
      metadata: { id: 'start_trigger', name: 'Start', category: 'triggers' },
      enabled: true,
    },
    {
      id: 'api',
      position: { x: 0, y: 0 },
      config: { tool: 'http_request', params: { url: '<start.nope>', method: 'GET' } },
      inputs: {},
      outputs: {},
      metadata: { id: 'api', name: 'Call' },
      enabled: true,
    },
  ],
  connections: [{ source: 'start', target: 'api' }],
  loops: {},
  parallels: {},
}

/** Runs the fixture as `userId`, and says why it stopped. */
async function runAs(userId: string, workflowId: string): Promise<string> {
  const executor = new DAGExecutor({
    workflow: RUN_FIXTURE,
    contextExtensions: {
      workspaceId,
      executionId: generateId(),
      userId,
      principal: session(userId),
    },
  })
  return executor.execute(workflowId).then(
    () => 'finished',
    (error: unknown) => getErrorMessage(error)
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
      [organizationId, otherOrganizationId, emptyOrganizationId].map((id) => ({
        id,
        name: 'Exemption fixture',
        slug: id,
        createdAt: now,
        updatedAt: now,
      }))
    )
    await db
      .insert(member)
      .values(
        [
          { userId: ownerId, organizationId, role: 'owner' },
          { userId: adminId, organizationId, role: 'admin' },
          ...soloAdminIds.map((userId) => ({ userId, organizationId, role: 'admin' })),
          { userId: workspaceAdminId, organizationId, role: 'member' },
          { userId: foreignAdminId, organizationId: otherOrganizationId, role: 'owner' },
          { userId: emptyOrganizationOwnerId, organizationId: emptyOrganizationId, role: 'owner' },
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
      {
        id: generateId(),
        organizationId: emptyOrganizationId,
        name: 'Everyone',
        createdBy: emptyOrganizationOwnerId,
        isDefault: true,
        config: { disableWorkspaceCreation: true },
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
    await db.delete(auditLog).where(inArray(auditLog.actorId, userIds))
    await db.delete(invitation).where(eq(invitation.organizationId, organizationId))
    await deleteWorkspaceFixture(db, inArray(workspace.ownerId, userIds))
    await db.delete(project).where(inArray(project.ownerId, userIds))
    await db
      .delete(organization)
      .where(inArray(organization.id, [organizationId, otherOrganizationId, emptyOrganizationId]))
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
    expect(await resolvePersonalKeyAccess(userId, organizationId)).toMatchObject({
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

  it('records the group an admin was let past', async () => {
    const [actorId] = soloAdminIds
    await sendInvitationBatch.execute({
      principal: session(actorId),
      input: { workspaceIds: [workspaceId], emails: [invitee()], permission: 'read' },
    })
    await vi.waitFor(async () =>
      expect(await allExemptionEntries(actorId)).toMatchObject([
        {
          workspaceId,
          resourceType: 'permission_group',
          resourceId: workspaceGroupId,
          resourceName: 'Workspace',
          metadata: {
            restriction: 'invitations.send',
            operation: sendInvitationBatch.operation.id,
            actor: { kind: 'session' },
          },
        },
      ])
    )
    expect(await exemptionEntries(workspaceAdminId, 'invitations.send')).toEqual([])
  })

  it('tells an attempt of a restriction once, also from the parts it authorizes separately', async () => {
    const told: string[] = []
    const access = await resolvePermissionGroupAccess(adminId, workspaceId, organizationId, {
      grants: true,
    })
    const tell = (name: string, run: () => void) =>
      withExemptionListener(({ restriction }) => told.push(`${name} ${restriction}`), run, name)
    const check = () => isCapabilityRefused('invitations.send', access)
    tell('create', () => {
      tell('create', check)
      check()
      tell('invite', check)
    })
    expect(told).toEqual(['create invitations.send', 'invite invitations.send'])
  })

  it('records what an admin does through a gate outside any operation, when it names one', async () => {
    const [, actorId] = soloAdminIds
    const manage = (userId: string, attempt?: string) =>
      isWorkspaceCapabilityWithheld(userId, workspaceId, 'secrets.manage', {
        grants: true,
        attempt,
      })
    expect(await manage(workspaceAdminId, 'fixture.save')).toBe(true)
    expect(await manage(actorId)).toBe(false)
    expect(await manage(actorId, 'fixture.save')).toBe(false)

    const createKey = (userId: string) =>
      personalKeyScopesRefusal(userId, ['api:write'], 'fixture.create_key')
    expect(await createKey(workspaceAdminId)).toContain('API keys')
    expect(await createKey(actorId)).toBeNull()

    const searchWithKey = (userId: string) =>
      requireOrganizationSubjectMembership(
        userId,
        organizationId,
        'member',
        'none',
        true,
        createPersonalApiKeyPrincipal({ userId }),
        { searchApi: true }
      )
    await expect(searchWithKey(workspaceAdminId)).rejects.toMatchObject({
      name: 'SearchApiNotGrantedError',
    })
    await withExemptionListener(
      (use) => recordExemptionUse(use, { attempt: { operation: 'fixture.search' } }),
      () => searchWithKey(actorId)
    )

    await vi.waitFor(async () => {
      const used = (await allExemptionEntries(actorId)).map(({ metadata }) => {
        const { operation, restriction } = toRecord(metadata)
        return `${operation} ${restriction}`
      })
      expect(used.sort()).toEqual([
        'fixture.create_key api_keys.manage',
        'fixture.save secrets.manage',
        'fixture.search search_api',
      ])
    })
    expect(await allExemptionEntries(workspaceAdminId)).toEqual([])
  })

  it('records the default workspace a first load creates for an owner', async () => {
    signIn(emptyOrganizationOwnerId)
    const response = await listWorkspaces(
      createMockRequest('GET', undefined, undefined, `${ORIGIN}/api/workspaces?scope=active`),
      NO_PARAMS
    )
    expect((await response.json()).workspaces).toMatchObject([
      { organizationId: emptyOrganizationId },
    ])
    await vi.waitFor(async () =>
      expect(await exemptionEntries(emptyOrganizationOwnerId, 'workspace.create')).toMatchObject([
        { metadata: { operation: organizationWorkspaceOperations.create.id } },
      ])
    )
  })

  it('records the API key a CLI sign-in mints for an admin at the poll that mints it, not at approval', async () => {
    const [, , , , actorId] = soloAdminIds
    const requestId = sha256Base64Url(generateId())
    const verifier = sha256Base64Url(generateId())
    /** The poll refuses a caller whose address it cannot tell. */
    const post = (body: object) =>
      createMockRequest(
        'POST',
        body,
        { 'x-forwarded-for': '203.0.113.7' },
        `${ORIGIN}/api/cli/auth`
      )
    signIn(actorId)
    const approved = await approveCliSignIn(
      post({
        request: requestId,
        challenge: sha256Base64Url(verifier),
        scope: 'platform',
      }),
      NO_PARAMS
    )
    expect(approved.status).toBe(200)
    const polled = await pollCliSignIn(post({ request: requestId, verifier }), NO_PARAMS)
    expect(await polled.json()).toMatchObject({ status: 'complete' })
    await vi.waitFor(async () =>
      expect(await exemptionEntries(actorId, 'api_keys.manage')).toMatchObject([
        {
          metadata: {
            operation: 'cli.sign_in',
            context: { requestId: polled.headers.get('x-request-id') },
          },
        },
      ])
    )
  })

  it('records every blocked integration in a workflow an admin saves', async () => {
    const [, , actorId] = soloAdminIds
    const blocks = [{ type: 'api' }, { type: 'slack_v2' }, { type: 'function' }]
    const save = (userId: string) =>
      withExemptionAudit({ principal: session(userId), operation: workflowOperations.create }, () =>
        findWithheldBlockType({ userId, grants: true, workspaceId, blocks })
      )
    expect(await save(workspaceAdminId)).toBe('api')
    expect(await save(actorId)).toBeNull()
    await vi.waitFor(async () => {
      const used = (await allExemptionEntries(actorId)).map(
        ({ metadata }) => toRecord(metadata).restriction
      )
      expect(used.sort()).toEqual(['integration:api', 'integration:function'])
    })
  })

  it('records what an import lets an admin past, not what its preview only checks', async () => {
    const [, , , actorId] = soloAdminIds
    const input = {
      workspaceId,
      workflow: {
        blocks: {
          call: {
            id: 'call',
            type: 'api',
            name: 'Call',
            position: { x: 0, y: 0 },
            enabled: true,
            outputs: {},
            subBlocks: {},
          },
        },
        edges: [],
        loops: {},
        parallels: {},
      },
    }
    await previewWorkflowImport.execute({ principal: session(actorId), input })
    await withExemptionAudit(
      { principal: session(actorId), operation: workflowOperations.import },
      () =>
        findWithheldBlockType({
          userId: actorId,
          grants: true,
          workspaceId,
          blocks: [{ type: 'api' }],
        })
    )
    await vi.waitFor(async () => {
      const used = (await allExemptionEntries(actorId)).map(({ metadata }) => {
        const { operation, restriction } = toRecord(metadata)
        return `${operation} ${restriction}`
      })
      expect(used).toEqual(['workflows.import integration:api'])
    })
  })

  it('treats a download as an attempt, and the list it is picked from as a page load', () => {
    expect(isPageRead(session(adminId), workflowOperations.export)).toBe(false)
    expect(isPageRead(session(adminId), logOperations.list)).toBe(true)
  })

  it('records nothing for an exemption that only decided what a page shows', async () => {
    await withExemptionAudit(
      {
        principal: createPersonalApiKeyPrincipal({ userId: adminId }),
        operation: organizationWorkspaceOperations.list,
      },
      () => listWorkspacesForViewer({ userId: adminId, activeOrganizationId: organizationId })
    )
    await withExemptionAudit(
      { principal: session(adminId), operation: organizationWorkspaceOperations.list },
      () => getWorkspaceCreationPolicy({ userId: adminId, grants: true })
    )
    expect(await exemptionEntries(adminId, 'workspace.create')).toEqual([])

    await withExemptionAudit(
      { principal: session(adminId), operation: organizationWorkspaceOperations.create },
      () => getWorkspaceCreationPolicy({ userId: adminId, grants: true })
    )
    await vi.waitFor(async () =>
      expect(await exemptionEntries(adminId, 'workspace.create')).toMatchObject([
        { workspaceId: null, resourceName: 'Everyone', metadata: { organizationId } },
      ])
    )
  })

  it('records the integration an admin run uses, and refuses the same run by a member', async () => {
    const workflowId = generateId()
    expect(await runAs(workspaceAdminId, workflowId)).toContain('Integration "api" is not allowed')
    expect(await runAs(adminId, workflowId)).toContain('"nope" doesn\'t exist')
    await vi.waitFor(async () =>
      expect(await exemptionEntries(adminId, 'integration:api')).toMatchObject([
        { workspaceId, resourceId: workspaceGroupId, metadata: { workflowId } },
      ])
    )
    expect(await exemptionEntries(workspaceAdminId, 'integration:api')).toEqual([])
  })

  it('records the denied tool an admin has Chat call', async () => {
    const chatId = generateId()
    const callFromChat = (userId: string) =>
      executeTool(
        'slack_message',
        {
          text: 'Exemption fixture',
          _context: { userId, workspaceId, copilotToolExecution: true },
        },
        {
          operationContext: {
            workflowId: '',
            userId,
            governedUserId: userId,
            governedSubjectHoldsGrants: true,
            workspaceId,
            chatId,
            toolCallId: generateId(),
            copilotToolExecution: true,
          },
        }
      )
    const refusal = 'Tool "slack_message" is not allowed'
    expect((await callFromChat(workspaceAdminId)).error).toContain(refusal)
    expect((await callFromChat(adminId)).error).not.toContain(refusal)
    await vi.waitFor(async () =>
      expect(await exemptionEntries(adminId, 'tool:slack_message')).toMatchObject([
        { workspaceId, metadata: { toolId: 'slack_message', chatId } },
      ])
    )
  })

  it('creates an organization workspace for an admin and refuses a member', async () => {
    const policy = await getWorkspaceCreationPolicy({ userId: adminId, grants: true })
    expect(policy).toMatchObject({ canCreate: true, organizationId })
    const created = await createWorkspace({
      ...policy,
      userId: adminId,
      grants: true,
      name: 'Admin workspace',
    })
    expect(created.organizationId).toBe(organizationId)

    expect(
      await getWorkspaceCreationPolicy({ userId: workspaceAdminId, grants: true })
    ).toMatchObject({
      canCreate: false,
      blockedReasonCode: 'permission-group-denied',
    })
    await expect(
      createWorkspace({
        ...policy,
        userId: workspaceAdminId,
        grants: true,
        name: 'Member workspace',
      })
    ).rejects.toBeInstanceOf(WorkspaceCreationCapabilityWithheldError)
  })

  it('creates a personal workspace for an organization admin and refuses a member', async () => {
    const policy = await getWorkspaceCreationPolicy({
      userId: adminId,
      grants: true,
      pinOrganization: true,
    })
    expect(policy).toMatchObject({ canCreate: true, workspaceMode: 'personal' })
    const created = await createWorkspace({
      ...policy,
      userId: adminId,
      grants: true,
      name: 'Admin personal',
    })
    expect(created.organizationId).toBeNull()

    expect(
      await getWorkspaceCreationPolicy({
        userId: workspaceAdminId,
        grants: true,
        pinOrganization: true,
      })
    ).toMatchObject({ canCreate: false, blockedReasonCode: 'permission-group-denied' })
    await expect(
      createWorkspace({
        ...policy,
        userId: workspaceAdminId,
        grants: true,
        billedAccountUserId: workspaceAdminId,
        name: 'Member personal',
      })
    ).rejects.toBeInstanceOf(WorkspaceCreationCapabilityWithheldError)
    expect(
      await db.select().from(workspace).where(eq(workspace.ownerId, workspaceAdminId))
    ).toEqual([])
  })

  it.each<[string, string, (userIsActing: boolean) => Promise<unknown>]>([
    [
      'turn browser telemetry back on',
      'Browser telemetry is not available',
      (userIsActing) =>
        updateCurrentUserPreferences.execute({
          principal: createCopilotChatPrincipal(
            { userId: adminId, userIsActing, workspaceId, chatId: generateId() },
            'sim:settings'
          ),
          input: { telemetryEnabled: true },
        }),
    ],
    [
      'add member sign-in to a Search source',
      'Managing integrations is not available',
      (userIsActing) =>
        approveSearchIntegration.execute({
          principal: createTrustedOrganizationCopilotPrincipal(
            {
              userId: adminId,
              userIsActing,
              organizationId,
              chatId: generateId(),
              delegationId: generateId(),
            },
            { audience: 'sim:knowledge', ttlMs: 60_000 }
          ),
          input: { organizationId, connectorType: 'gmail', approved: true },
        }),
    ],
    [
      'fork a workspace',
      'does not allow creating workspaces',
      (userIsActing) => {
        const principal = createCopilotChatPrincipal(
          { userId: adminId, userIsActing, workspaceId, chatId: generateId() },
          'sim:workspaces'
        )
        markCopilotWorkspaceInvocation(principal, { ...NO_SECRET_AUTHORITY, userIsActing })
        return previewWorkspaceFork.execute({ principal, input: { workspaceId } })
      },
    ],
  ])(
    'lets an admin %s from Chat, but not a turn that stands in for them',
    async (_, refusal, attempt) => {
      await expect(attempt(false)).rejects.toMatchObject({
        code: 'forbidden',
        message: expect.stringContaining(refusal),
      })
      await attempt(true)
    }
  )

  it('shows a turn that stands in for an admin only what the group allows', async () => {
    const readFromChat = async (userIsActing: boolean) => {
      const [settings, modes, catalog] = await Promise.all([
        getCurrentUserSettingsUseCase.execute({
          principal: createCopilotChatPrincipal(
            { userId: adminId, userIsActing, workspaceId, chatId: generateId() },
            'sim:settings'
          ),
          input: {},
        }),
        openableConversationModes({
          organizationId,
          userId: adminId,
          role: 'admin',
          seatClass: 'platform',
          grants: userIsActing,
        }),
        loadAssistantIntegrationTools({ organizationId, userId: adminId, grants: userIsActing }),
      ])
      return {
        telemetryManaged: settings.telemetryManagedByOrganization,
        canBuild: modes.organization.includes('agent'),
        catalogRestricted: catalog.access.config?.hideIntegrationsTab ?? false,
      }
    }
    expect(await readFromChat(false)).toEqual({
      telemetryManaged: true,
      canBuild: false,
      catalogRestricted: true,
    })
    expect(await readFromChat(true)).toEqual({
      telemetryManaged: false,
      canBuild: true,
      catalogRestricted: false,
    })
  })

  it('records the Build chat an admin starts or sends to, but not a question or a preview', async () => {
    const chat = { principal: session(adminId), input: { organizationId, mode: 'agent' as const } }
    const buildOperations = async () =>
      (await exemptionEntries(adminId, 'workspace.create')).map(
        ({ metadata }) => toRecord(metadata).operation
      )
    const before = await buildOperations()

    await withNamedAttempt('fixture.openable_modes', () =>
      openableConversationModes({
        organizationId,
        userId: adminId,
        role: 'admin',
        seatClass: 'platform',
        grants: true,
      })
    )
    await authorizeOrganizationChat.execute(chat)
    await previewWorkspaceFork.execute({ principal: session(adminId), input: { workspaceId } })
    await withNamedAttempt('fixture.send', () => authorizeOrganizationChat.execute(chat))
    await createOrganizationChat.execute(chat)

    await vi.waitFor(async () =>
      expect((await buildOperations()).sort()).toEqual(
        [...before, 'fixture.send', 'organization.chats.create'].sort()
      )
    )
  })
})
