import { UNATTRIBUTED_TURN_ACTOR_NAME } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, user } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import {
  createDelegatedPrincipal,
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
} from '@sim/testing/factories/principal.factory'
import { permissionCheckMock } from '@sim/testing/mocks/permission-check.mock'
import {
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
} from '@sim/testing/mocks/permission-group-scope.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import {
  workspacesPolicyMock,
  workspacesPolicyMockFns,
} from '@sim/testing/mocks/workspaces-policy.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { batchWorkspaceInvitationBodySchema } from '@/lib/api/contracts/invitations'
import { authenticatedPerson, turnSubject } from '@/lib/permission-groups/governed-subject'

const hoisted = vi.hoisted(() => ({
  orgContext: vi.fn(),
  workspaceContext: vi.fn(),
  orgSend: vi.fn(),
  workspaceSend: vi.fn(),
}))
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/lib/workspaces/policy', () => workspacesPolicyMock)
vi.mock('@/lib/invitations/organization-invitations', () => ({
  prepareOrganizationInvitationContext: hoisted.orgContext,
}))
vi.mock('@/lib/organizations/application/invitations', () => ({
  createOrganizationInvitation: { execute: hoisted.orgSend },
}))
vi.mock('@/lib/invitations/workspace-invitations', () => ({
  prepareWorkspaceInvitationContext: hoisted.workspaceContext,
  createWorkspaceInvitation: hoisted.workspaceSend,
  WorkspaceInvitationError: class extends Error {
    status: number
    email?: string
    constructor({ message, status, email }: { message: string; status: number; email?: string }) {
      super(message)
      this.status = status
      this.email = email
    }
  },
}))
vi.mock('@/lib/permission-groups/permission-check', () => permissionCheckMock)

import { SIM_CLI_CLIENT_ID } from '@/lib/auth/oauth-provider'
import {
  sendInvitationBatch,
  sendOrganizationInvitationBatch,
  sendWorkspaceInvitationBatch,
} from '@/lib/invitations/application/send-invitation-batch'
import {
  type createWorkspaceInvitation,
  WorkspaceInvitationError,
} from '@/lib/invitations/workspace-invitations'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'

const mocks = {
  ...hoisted,
  invitePolicy: workspacesPolicyMockFns.mockGetWorkspaceInvitePolicy,
  canonicalWorkspace: workspaceContextMockFns.mockResolveActiveWorkspaceApplicationContext,
  workspaceRole: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  config: permissionGroupScopeMockFns.mockResolvePermissionGroupConfig,
}
permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization.mockImplementation(
  (...args: Parameters<typeof mocks.config>) => mocks.config(...args)
)

const principal = createSessionPrincipal({ userId: 'admin-user', sessionId: 'session' })
const personal = createPersonalApiKeyPrincipal({ userId: 'admin-user', keyId: 'key' })
const oauth = {
  kind: 'oauth_access_token',
  userId: 'admin-user',
  clientId: 'client',
  tokenId: 'token',
  scopes: ['api:read', 'api:write'],
  expiresAt: new Date('2099-01-01'),
} as const
const canonicalWorkspace = {
  workspaceId: 'workspace',
  workspaceOrganizationId: 'org-target',
  allowPersonalApiKeys: true,
  billedAccountUserId: 'other-user',
}
const lockedWorkspace = {
  id: 'workspace',
  name: 'Workspace',
  ownerId: 'other-user',
  organizationId: 'org-target',
  workspaceMode: 'organization' as const,
  allowPersonalApiKeys: true,
  billedAccountUserId: 'other-user',
}
const orgInput = {
  workspaceIds: [],
  organizationId: 'org-target',
  emails: ['person@example.com'],
  membership: 'member' as const,
}
const invitation = {
  id: 'invite',
  email: 'person@example.com',
  workspaceIds: [],
  permission: 'read',
  membershipIntent: 'internal',
}

beforeEach(() => {
  resetDbChainMock()
  queueTableRows(user, [{ name: 'Current Admin', email: 'admin@example.com' }])
  mocks.orgContext.mockImplementation(async (context) => context)
  mocks.workspaceContext.mockResolvedValue({
    targets: [{ workspaceId: 'workspace' }],
    organizationId: 'org-target',
  })
  mocks.orgSend.mockResolvedValue(invitation)
  mocks.workspaceSend.mockResolvedValue({ ...invitation, workspaceIds: ['workspace'] })
  mocks.canonicalWorkspace.mockResolvedValue(canonicalWorkspace)
  mocks.workspaceRole.mockResolvedValue('admin')
  mocks.config.mockResolvedValue(null)
  mocks.invitePolicy.mockResolvedValue({
    allowed: true,
    requiresSeat: false,
    reason: null,
    organizationId: 'org-target',
    upgradeRequired: false,
  })
})
afterEach(resetDbChainMock)

describe('invitation batch application boundary', () => {
  it.each([
    [
      'the person whose Chat turn sent it',
      true,
      { id: 'admin-user', name: 'Current Admin', email: 'admin@example.com' },
    ],
    [
      'no one for a stand-in turn',
      false,
      { id: null, name: UNATTRIBUTED_TURN_ACTOR_NAME, email: null },
    ],
  ])('has the invitation’s entries name %s', async (_label, userIsActing, auditActor) => {
    await sendWorkspaceInvitationBatch.execute({
      principal: createDelegatedPrincipal({
        subjectUserId: 'admin-user',
        workspaceId: 'workspace',
        audience: 'sim:settings',
        userIsActing,
      }),
      input: { workspaceIds: ['workspace'], emails: ['person@example.com'] },
    })
    expect(mocks.workspaceContext).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        inviter: turnSubject({ userId: 'admin-user', userIsActing }),
        auditActor: expect.objectContaining(auditActor),
      })
    )
  })

  it('allows empty workspace grants only for an explicitly scoped internal org invitation', () => {
    expect(batchWorkspaceInvitationBodySchema.safeParse(orgInput).success).toBe(true)
    expect(
      batchWorkspaceInvitationBodySchema.safeParse({ ...orgInput, organizationId: undefined })
        .success
    ).toBe(false)
    expect(
      batchWorkspaceInvitationBodySchema.safeParse({ ...orgInput, membership: 'external' }).success
    ).toBe(false)
    expect(
      batchWorkspaceInvitationBodySchema.safeParse({
        workspaceIds: ['workspace'],
        emails: ['person@example.com'],
      }).success
    ).toBe(true)
  })

  describe.each([
    ['the mixed organization and workspace batch', sendInvitationBatch],
    ['the workspace batch shared with Chat', sendWorkspaceInvitationBatch],
  ] as const)('direct credentials on %s', (_name, useCase) => {
    it('rejects workspace API keys before any user or scope lookup', async () => {
      await expect(
        useCase.execute({
          principal: {
            kind: 'workspace_api_key',
            workspaceId: 'workspace',
            keyId: 'key',
            access: 'write',
          },
          input: orgInput,
        })
      ).rejects.toMatchObject({ detailCode: 'WORKSPACE_KEY_OPERATION_NOT_PERMITTED' })
      expect(dbChainMockFns.select).not.toHaveBeenCalled()
      expect(mocks.orgContext).not.toHaveBeenCalled()
    })

    it('rejects read-only OAuth before any protected lookup', async () => {
      await expect(
        useCase.execute({
          principal: { ...oauth, scopes: ['api:read'] },
          input: { workspaceIds: ['workspace'], emails: ['person@example.com'] },
        })
      ).rejects.toMatchObject({ detailCode: 'INSUFFICIENT_SCOPE' })
      expect(mocks.canonicalWorkspace).not.toHaveBeenCalled()
      expect(dbChainMockFns.select).not.toHaveBeenCalled()
    })

    it.each([null, 'write', 'read'])(
      'refuses workspace role %s before invitation preparation',
      async (role) => {
        mocks.workspaceRole.mockResolvedValue(role)
        await expect(
          useCase.execute({
            principal: personal,
            input: { workspaceIds: ['workspace'], emails: ['person@example.com'] },
          })
        ).rejects.toThrow()
        expect(mocks.workspaceContext).not.toHaveBeenCalled()
        expect(mocks.workspaceSend).not.toHaveBeenCalled()
      }
    )

    it('refuses a workspace that disabled personal keys before invitation preparation', async () => {
      mocks.canonicalWorkspace.mockResolvedValue({
        ...canonicalWorkspace,
        allowPersonalApiKeys: false,
      })
      await expect(
        useCase.execute({
          principal: personal,
          input: { workspaceIds: ['workspace'], emails: ['person@example.com'] },
        })
      ).rejects.toMatchObject({ detailCode: 'PERSONAL_API_KEYS_DISABLED' })
      expect(mocks.workspaceContext).not.toHaveBeenCalled()
    })

    it('stops later recipients when permission-group invitation access is withdrawn', async () => {
      mocks.workspaceSend.mockImplementationOnce(async () => {
        mocks.config.mockResolvedValue({
          ...DEFAULT_PERMISSION_GROUP_CONFIG,
          disableInvitations: true,
        })
        return { ...invitation, workspaceIds: ['workspace'] }
      })
      const result = await useCase.execute({
        principal: personal,
        input: { workspaceIds: ['workspace'], emails: ['person@example.com', 'other@example.com'] },
      })
      expect(result).toMatchObject({
        success: false,
        successful: ['person@example.com'],
        failed: [{ email: 'other@example.com', error: expect.stringMatching(/invitation/i) }],
      })
      expect(mocks.workspaceSend).toHaveBeenCalledTimes(1)
      expect(mocks.config).toHaveBeenLastCalledWith(
        authenticatedPerson('admin-user'),
        'workspace',
        'org-target',
        db
      )
    })

    it.each([
      [personal, { disableInvitations: true }],
      [oauth, { disableInvitations: true }],
      [personal, { disablePersonalApiKeys: true }],
      [oauth, { disableOAuthAppAccess: true }],
      [{ ...oauth, clientId: SIM_CLI_CLIENT_ID }, { disableCliAccess: true }],
    ] as const)(
      'rechecks $0.kind admission using the locked transaction after allowed preflight',
      async (principal, restriction) => {
        const tx = new Proxy(await db.transaction(async (lockedTx) => lockedTx), {})
        const write = vi.fn()
        mocks.workspaceSend.mockImplementationOnce(
          async (input: Parameters<typeof createWorkspaceInvitation>[0]) => {
            mocks.config.mockImplementation(
              async (_subject, _workspace, _organization, executor) =>
                executor === tx ? { ...DEFAULT_PERMISSION_GROUP_CONFIG, ...restriction } : null
            )
            expect(input.validateLockedWorkspace).toBeTypeOf('function')
            await input.validateLockedWorkspace?.(tx, lockedWorkspace, 'invite')
            write()
            return invitation
          }
        )
        const result = await useCase.execute({
          principal,
          input: { workspaceIds: ['workspace'], emails: ['person@example.com'] },
        })
        expect(result).toMatchObject({
          success: false,
          successful: [],
          added: [],
          invitations: [],
          failed: [{ email: 'person@example.com', error: expect.any(String) }],
        })
        expect(write).not.toHaveBeenCalled()
        expect(mocks.workspaceRole).toHaveBeenLastCalledWith(
          'admin-user',
          'workspace',
          'org-target',
          tx,
          { forUpdate: true }
        )
        expect(mocks.config).toHaveBeenLastCalledWith(
          authenticatedPerson('admin-user'),
          'workspace',
          'org-target',
          tx
        )
      }
    )

    it('refuses a plan disabled after preflight using the locked billing context', async () => {
      const tx = new Proxy(await db.transaction(async (lockedTx) => lockedTx), {})
      const write = vi.fn()
      mocks.invitePolicy.mockResolvedValueOnce({
        allowed: false,
        requiresSeat: false,
        reason: 'Upgrade to invite teammates',
        organizationId: 'org-target',
        upgradeRequired: true,
      })
      mocks.workspaceSend.mockImplementationOnce(
        async (input: Parameters<typeof createWorkspaceInvitation>[0]) => {
          expect(input.validateLockedWorkspace).toBeTypeOf('function')
          await input.validateLockedWorkspace?.(tx, lockedWorkspace, 'invite')
          write()
          return invitation
        }
      )
      const result = await useCase.execute({
        principal: personal,
        input: { workspaceIds: ['workspace'], emails: ['person@example.com'] },
      })
      expect(result).toMatchObject({
        success: false,
        failed: [{ email: 'person@example.com', error: 'Upgrade to invite teammates' }],
      })
      expect(mocks.invitePolicy).toHaveBeenCalledExactlyOnceWith(lockedWorkspace, tx)
      expect(write).not.toHaveBeenCalled()
    })
  })

  it('deduplicates normalized addresses and preserves actionable per-email refusals', async () => {
    mocks.orgSend.mockRejectedValue(
      new WorkspaceInvitationError({
        message: 'No available seats',
        status: 400,
        email: 'person@example.com',
      })
    )
    const result = await sendInvitationBatch.execute({
      principal,
      input: { ...orgInput, emails: ['person@example.com', ' PERSON@example.com '] },
    })
    expect(result.failed).toEqual([
      { email: 'person@example.com', error: 'No available seats' },
      {
        email: 'person@example.com',
        error: 'person@example.com appears more than once in this invitation batch',
      },
    ])
    expect(mocks.orgSend).toHaveBeenCalledTimes(1)
  })
})

const delegated = {
  kind: 'organization_delegated',
  serviceId: 'copilot',
  userIsActing: true,
  subjectUserId: 'admin-user',
  organizationId: 'org-target',
  delegationId: 'invites',
  audience: 'sim:settings',
  issuedAt: new Date(),
  expiresAt: new Date(Date.now() + 60_000),
  resourceScope: { chatId: 'chat' },
} as const

describe('organization invitation delegation', () => {
  it.each([{ role: 'member' }, { role: null }])(
    'refuses revoked or insufficient role before delivery',
    async ({ role }) => {
      queueTableRows(member, role ? [{ role }] : [])
      await expect(
        sendOrganizationInvitationBatch.execute({ principal: delegated, input: orgInput })
      ).rejects.toThrow()
      expect(mocks.orgContext).not.toHaveBeenCalled()
      expect(mocks.orgSend).not.toHaveBeenCalled()
    }
  )
  it.each([
    { organizationId: 'foreign' },
    { audience: 'sim:knowledge' },
    { expiresAt: new Date(0) },
  ])('rejects invalid delegation', async (change) => {
    await expect(
      sendOrganizationInvitationBatch.execute({
        principal: { ...delegated, ...change },
        input: orgInput,
      })
    ).rejects.toThrow()
    expect(mocks.orgSend).not.toHaveBeenCalled()
  })
  it('does not let organization authority grant workspace access', async () => {
    await expect(
      sendOrganizationInvitationBatch.execute({
        principal: delegated,
        input: { ...orgInput, workspaceIds: ['foreign-workspace'] },
      })
    ).rejects.toThrow('cannot grant workspace access')
    expect(mocks.workspaceContext).not.toHaveBeenCalled()
    expect(mocks.workspaceSend).not.toHaveBeenCalled()
  })
})

it('enforces invitation capability on delegated admins before sending', async () => {
  queueTableRows(member, [{ role: 'admin' }])
  mocks.config.mockResolvedValue({ disableInvitations: true })
  await expect(
    sendOrganizationInvitationBatch.execute({ principal: delegated, input: orgInput })
  ).rejects.toThrow()
  expect(mocks.orgSend).not.toHaveBeenCalled()
})

describe('workspace invitation delegation', () => {
  const actor = {
    kind: 'delegated',
    serviceId: 'copilot',
    userIsActing: true,
    subjectUserId: 'admin-user',
    workspaceId: 'workspace',
    delegationId: 'workspace-invites',
    audience: 'sim:settings',
    issuedAt: new Date(),
    expiresAt: new Date(Date.now() + 60_000),
  } as const
  const input = { ...orgInput, workspaceIds: ['workspace'] }

  it.each([[], ['foreign'], ['workspace', 'foreign']])(
    'rejects targets outside the delegated workspace: %j',
    async (workspaceIds) => {
      await expect(
        sendWorkspaceInvitationBatch.execute({
          principal: actor,
          input: { ...input, workspaceIds },
        })
      ).rejects.toThrow()
      expect(mocks.workspaceContext).not.toHaveBeenCalled()
      expect(mocks.workspaceSend).not.toHaveBeenCalled()
    }
  )

  it.each([{ audience: 'sim:knowledge' }, { expiresAt: new Date(0) }, { serviceId: 'untrusted' }])(
    'rejects invalid workspace grants before delivery: %j',
    async (patch) => {
      await expect(
        sendWorkspaceInvitationBatch.execute({ principal: { ...actor, ...patch }, input })
      ).rejects.toThrow()
      expect(mocks.workspaceSend).not.toHaveBeenCalled()
    }
  )

  it('admits the delegating user while they hold current admin authority', async () => {
    const result = await sendWorkspaceInvitationBatch.execute({ principal: actor, input })
    expect(result).toMatchObject({ success: true, successful: ['person@example.com'] })
  })

  it('refuses an admin whose permission group disables invitations', async () => {
    mocks.config.mockResolvedValue({ ...DEFAULT_PERMISSION_GROUP_CONFIG, disableInvitations: true })
    await expect(
      sendWorkspaceInvitationBatch.execute({ principal: actor, input })
    ).rejects.toThrow()
    expect(mocks.workspaceContext).not.toHaveBeenCalled()
    expect(mocks.workspaceSend).not.toHaveBeenCalled()
  })

  it('rechecks current admin authority before delivery', async () => {
    mocks.workspaceRole.mockResolvedValue('write')
    await expect(
      sendWorkspaceInvitationBatch.execute({ principal: actor, input })
    ).rejects.toThrow()
    expect(mocks.workspaceSend).not.toHaveBeenCalled()
  })
})
