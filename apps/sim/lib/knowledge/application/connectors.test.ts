import { member } from '@sim/db/schema'
import { dbChainMockFns, queueTableRows, resetDbChainMock } from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import {
  credentialsAccessMock,
  credentialsAccessMockFns,
} from '@sim/testing/mocks/credentials-access.mock'
import { environmentUtilsMockFns } from '@sim/testing/mocks/environment-utils.mock'
import { featureFlagsMock } from '@sim/testing/mocks/feature-flags.mock'
import {
  internalAwsCredentialsMock,
  internalAwsCredentialsMockFns,
} from '@sim/testing/mocks/internal-aws-credentials.mock'
import {
  knowledgeAccessScopeMock,
  knowledgeAccessScopeMockFns,
} from '@sim/testing/mocks/knowledge-access-scope.mock'
import { knowledgeAvailabilityMock } from '@sim/testing/mocks/knowledge-availability.mock'
import {
  knowledgeContextsMock,
  knowledgeContextsMockFns,
} from '@sim/testing/mocks/knowledge-contexts.mock'
import {
  permissionGroupsResolveMock,
  permissionGroupsResolveMockFns,
} from '@sim/testing/mocks/permission-groups-resolve.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  createConnector: vi.fn(),
  updateConnector: vi.fn(),
  deleteConnector: vi.fn(),
  syncConnector: vi.fn(),
  resolveBilling: vi.fn(),
  authorizeOrganizationCredentialUse: vi.fn(),
  validateConnectorConfig: vi.fn(),
  resolveMembersBinding: vi.fn(),
  provision: vi.fn(),
  decryptApiKey: vi.fn(),
  viewerMemberships: vi.fn(),
}))

vi.mock('@sim/audit', () => auditMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@/lib/knowledge/application/contexts', () => knowledgeContextsMock)

vi.mock('@/lib/knowledge/orchestration/connector-access', () => ({
  resolveKnowledgeConnectorMembersBinding: hoisted.resolveMembersBinding,
}))
vi.mock('@/lib/knowledge/connectors/member-provisioning', () => ({
  provisionKnowledgeConnectorMembersBinding: hoisted.provision,
  resolveViewerConnectorMemberships: hoisted.viewerMemberships,
}))
vi.mock('@/lib/knowledge/connectors/mirrored-access', () => ({
  assertConnectorMirrorsSourceAcls: async () => undefined,
}))
vi.mock('@/lib/knowledge/access/scope', () => knowledgeAccessScopeMock)
vi.mock('@/lib/knowledge/access/availability', () => knowledgeAvailabilityMock)

vi.mock('@/lib/knowledge/orchestration/connectors', () => ({
  performCreateKnowledgeConnector: hoisted.createConnector,
  performUpdateKnowledgeConnector: hoisted.updateConnector,
  performDeleteKnowledgeConnector: hoisted.deleteConnector,
  performSyncKnowledgeConnector: hoisted.syncConnector,
}))

vi.mock('@/lib/credentials/access', () => credentialsAccessMock)

vi.mock('@/lib/credentials/application/organization-credentials', () => ({
  authorizeOrganizationCredentialUse: hoisted.authorizeOrganizationCredentialUse,
}))

vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/lib/internal/aws/credentials', () => internalAwsCredentialsMock)
vi.mock('@/lib/core/config/feature-flags', () => featureFlagsMock)
vi.mock('@/lib/api-key/crypto', () => ({ decryptApiKey: hoisted.decryptApiKey }))

vi.mock('@/lib/permission-groups/resolve.server', () => permissionGroupsResolveMock)

vi.mock('@/connectors/registry.server', async () => ({
  CONNECTOR_REGISTRY: {
    ...Object.fromEntries(
      Object.values((await import('@/connectors/registry')).CONNECTOR_META_REGISTRY)
        .filter(({ auth }) => auth.mode === 'apiKey')
        .map((meta) => [meta.id, { ...meta, validateConfig: hoisted.validateConnectorConfig }])
    ),
    github: {
      auth: {
        mode: 'oauth',
        provider: 'github-repositories',
        apiKey: { label: 'Personal access token' },
      },
      validateConfig: hoisted.validateConnectorConfig,
    },
    confluence: {
      auth: { mode: 'oauth', requiredScopes: ['read:confluence-content.all'] },
      validateConfig: hoisted.validateConnectorConfig,
    },
    google_drive: {
      name: 'Google Drive',
      auth: {
        mode: 'oauth',
        provider: 'google-drive',
        adminCredentialType: 'service_account',
        serviceAccountScopes: ['https://www.googleapis.com/auth/drive.readonly'],
        adminServiceAccountScopes: [
          'https://www.googleapis.com/auth/drive.readonly',
          'https://www.googleapis.com/auth/admin.directory.user.readonly',
          'https://www.googleapis.com/auth/admin.directory.group.readonly',
          'https://www.googleapis.com/auth/admin.directory.domain.readonly',
        ],
        serviceAccountDelegationScopes: ['https://www.googleapis.com/auth/drive.readonly'],
        serviceAccountSubjectFieldId: 'adminEmail',
      },
      validateConfig: hoisted.validateConnectorConfig,
    },
  },
}))

import { internalOrchestrationErrorPolicy } from '@/lib/api/server/routes/internal-json-route'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import * as encryption from '@/lib/core/security/encryption'
import {
  createKnowledgeConnector,
  deleteKnowledgeConnector,
  resolveConnectorCredentialAccessToken,
  syncKnowledgeConnector,
  updateKnowledgeConnector,
  updateKnowledgeConnectorDocuments,
  validateConnectorSourceConfig,
} from '@/lib/knowledge/application/connectors'
import { ServiceAccountTokenError } from '@/lib/oauth/credential-service'
import * as githubInstallation from '@/lib/oauth/github-installation'
import { capabilityRefusal } from '@/lib/permission-groups/capability-assertions'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { confluenceConnectorMeta } from '@/connectors/confluence/meta'
import { gmailConnectorMeta } from '@/connectors/gmail/meta'
import { googleCalendarConnectorMeta } from '@/connectors/google-calendar/meta'
import { googleDriveConnectorMeta } from '@/connectors/google-drive/meta'
import { s3ConnectorMeta } from '@/connectors/s3/meta'

const mocks = {
  ...hoisted,
  getCredentialActorContext: credentialsAccessMockFns.mockGetCredentialActorContext,
  canUseCredential: credentialsAccessMockFns.mockCanUseCredential,
  resolveTokenIdentity: credentialsAccessMockFns.mockResolveCredentialTokenIdentity,
  resolveTokenBundle: authOAuthUtilsMockFns.mockResolveCredentialTokenBundle,
}

mocks.canUseCredential.mockReturnValue(undefined)
authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue(null)
knowledgeAccessScopeMockFns.mockCreateKnowledgeAccessProvider.mockImplementation(() => ({
  liveSourceConnectorCondition: async () => ({ type: 'live-sources' }),
}))

knowledgeContextsMockFns.mockResolveActiveKnowledgeResourceContext.mockImplementation(
  (...args: unknown[]) => knowledgeContextsMockFns.mockResolveActiveKnowledgeBaseContext(...args)
)
permissionGroupsResolveMockFns.mockGetUserPermissionConfigForOrganization.mockImplementation(
  (...args: unknown[]) => permissionGroupsResolveMockFns.mockGetUserPermissionConfig(...args)
)

const crossWorkspaceContext = {
  workspaceId: 'workspace-b',
  workspaceOrganizationId: null,
  allowPersonalApiKeys: true,
  billedAccountUserId: 'billing-owner-b',
  knowledgeBaseId: 'knowledge-b',
  knowledgeBase: { id: 'knowledge-b', name: 'Workspace B docs' },
}

const connectorContext = {
  ...crossWorkspaceContext,
  access: { get: async () => ({ kind: 'workspace' as const, tokens: ['ws', 'pub'] as const }) },
  connectorId: 'connector-b',
  connector: {
    id: 'connector-b',
    knowledgeBaseId: 'knowledge-b',
    connectorType: 'confluence',
    status: 'active',
  },
}

const delegatedPrincipal = {
  kind: 'delegated' as const,
  serviceId: 'copilot',
  subjectUserId: 'shared-user',
  workspaceId: 'workspace-a',
  delegationId: 'tool-call-1',
  audience: 'sim:knowledge',
  issuedAt: new Date(),
  expiresAt: new Date(Date.now() + 60_000),
  resourceScope: {},
}

const BILLING = { actorUserId: 'shared-user', workspaceId: 'workspace-a' } as never

describe('knowledge connector application use cases', () => {
  const patInput = {
    knowledgeBaseId: 'knowledge-b',
    connectorType: 'gitlab',
    apiKey: '{{GITLAB_PAT}}',
    sourceConfig: { project: 'group/project' },
    syncIntervalMinutes: 1440,
  }
  const patPrincipal = createSessionPrincipal({ userId: 'writer', sessionId: 'session' })

  it('resolves an API-key reference using the caller and canonical workspace before persistence', async () => {
    environmentUtilsMockFns.mockResolveEffectiveEnvironmentVariables.mockResolvedValue({
      GITLAB_PAT: { value: 'resolved-pat' },
    })
    mocks.createConnector.mockResolvedValueOnce({
      success: true,
      connector: { id: 'new-connector', connectorType: 'gitlab', accessMode: 'workspace' },
    })
    await createKnowledgeConnector.execute({ principal: patPrincipal, input: patInput })
    expect(environmentUtilsMockFns.mockResolveEffectiveEnvironmentVariables).toHaveBeenCalledWith(
      'writer',
      'workspace-b',
      ['GITLAB_PAT']
    )
    expect(mocks.createConnector).toHaveBeenCalledWith(
      expect.objectContaining({ apiKey: 'resolved-pat' })
    )
  })

  it('checks workspace write permission before resolving a secret', async () => {
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('read')
    await expect(
      createKnowledgeConnector.execute({ principal: patPrincipal, input: patInput })
    ).rejects.toMatchObject({ name: 'InsufficientWorkspacePermissionsError' })
    expect(environmentUtilsMockFns.mockResolveEffectiveEnvironmentVariables).not.toHaveBeenCalled()
    expect(mocks.createConnector).not.toHaveBeenCalled()
  })

  it.each([{ GITLAB_PAT: { value: 'resolved-pat' } }, { GITLAB_PAT: { value: '' } }])(
    'rejects a shell-style reference to an existing secret instead of storing it as the key',
    async (variables) => {
      environmentUtilsMockFns.mockResolveEffectiveEnvironmentVariables.mockResolvedValue(variables)
      await expect(
        createKnowledgeConnector.execute({
          principal: patPrincipal,
          input: { ...patInput, apiKey: ' $GITLAB_PAT ' },
        })
      ).rejects.toMatchObject({
        code: 'validation',
        message:
          'Secret references use {{GITLAB_PAT}}, not $GITLAB_PAT. Pass apiKey as "{{GITLAB_PAT}}" to use the secret.',
      })
      expect(environmentUtilsMockFns.mockResolveEffectiveEnvironmentVariables).toHaveBeenCalledWith(
        'writer',
        'workspace-b',
        ['GITLAB_PAT']
      )
      expect(mocks.createConnector).not.toHaveBeenCalled()
    }
  )

  it('refuses workspace-wide or unreviewed source ingestion into the canonical search index', async () => {
    knowledgeContextsMockFns.mockResolveActiveKnowledgeBaseContext.mockResolvedValue({
      ...crossWorkspaceContext,
      knowledgeBase: { ...crossWorkspaceContext.knowledgeBase, isSearchIndex: true },
    })
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('admin')
    for (const [connectorType, accessMode] of [
      ['confluence', 'workspace'],
      ['gitlab', 'workspace'],
      ['notion', 'members'],
    ] as const) {
      await expect(
        createKnowledgeConnector.execute({
          principal: createSessionPrincipal({ userId: 'admin', sessionId: 'session' }),
          input: {
            knowledgeBaseId: 'knowledge-b',
            connectorType,
            sourceConfig: {},
            syncIntervalMinutes: 60,
            accessMode,
          },
        })
      ).rejects.toThrow('Search sources must support')
    }
    expect(mocks.createConnector).not.toHaveBeenCalled()
  })

  beforeEach(() => {
    resetDbChainMock()
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')
    knowledgeContextsMockFns.mockResolveKnowledgeWorkspaceContext.mockResolvedValue(
      crossWorkspaceContext
    )
    mocks.viewerMemberships.mockResolvedValue(new Map())
    knowledgeContextsMockFns.mockResolveActiveKnowledgeBaseContext.mockResolvedValue(
      crossWorkspaceContext
    )
    knowledgeContextsMockFns.mockResolveActiveKnowledgeConnectorContext.mockResolvedValue(
      connectorContext
    )
    mocks.getCredentialActorContext.mockResolvedValue({
      credential: { id: 'credential-1', workspaceId: 'workspace-a' },
      member: { role: 'member' },
      hasWorkspaceAccess: true,
      canWriteWorkspace: true,
      isAdmin: false,
    })
    mocks.canUseCredential.mockImplementation(
      (access: { hasWorkspaceAccess: boolean; member: unknown; isAdmin: boolean }) =>
        access.hasWorkspaceAccess && (Boolean(access.member) || access.isAdmin)
    )
    mocks.resolveTokenIdentity.mockResolvedValue({ kind: 'oauth', userId: 'credential-owner' })
    mocks.resolveTokenBundle.mockResolvedValue({ accessToken: 'access-token' })
    mocks.decryptApiKey.mockResolvedValue({ decrypted: 'existing-pat' })
    mocks.validateConnectorConfig.mockResolvedValue({ valid: true })
    mocks.resolveBilling.mockResolvedValue(BILLING)
    permissionGroupsResolveMockFns.mockGetUserPermissionConfig.mockResolvedValue(null)
  })

  afterAll(resetDbChainMock)

  it('rejects a forged OAuth credential for central Drive creation before using its token', async () => {
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('admin')
    knowledgeContextsMockFns.mockResolveActiveKnowledgeBaseContext.mockResolvedValue({
      ...crossWorkspaceContext,
      workspaceId: 'workspace-a',
    })
    mocks.createConnector.mockImplementationOnce(
      async (input: { resolveAccessToken: (credentialId: string) => Promise<unknown> }) => {
        await input.resolveAccessToken('credential-1')
        throw new Error('An ineligible credential reached connector persistence')
      }
    )
    await expect(
      createKnowledgeConnector.execute({
        principal: createSessionPrincipal({ userId: 'admin', sessionId: 'session' }),
        input: {
          knowledgeBaseId: 'knowledge-b',
          connectorType: 'google_drive',
          credentialId: 'credential-1',
          accessMode: 'admin',
          sourceConfig: { adminEmail: 'admin@corp.com' },
          syncIntervalMinutes: 60,
        },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('requires a service account'),
    })
    expect(mocks.resolveTokenBundle).not.toHaveBeenCalled()
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
  })

  it('refuses another service’s credential for an S3 connector before resolving it', async () => {
    mocks.getCredentialActorContext.mockResolvedValueOnce({
      credential: {
        id: 'credential-1',
        workspaceId: 'workspace-b',
        providerId: 'google-service-account',
      },
      member: { role: 'admin' },
      hasWorkspaceAccess: true,
      canWriteWorkspace: true,
      isAdmin: true,
    })
    mocks.createConnector.mockImplementationOnce(
      async (input: { resolveAccessToken: (credentialId: string) => Promise<unknown> }) => {
        await input.resolveAccessToken('credential-1')
        throw new Error('An ineligible credential reached connector persistence')
      }
    )
    await expect(
      createKnowledgeConnector.execute({
        principal: patPrincipal,
        input: {
          knowledgeBaseId: 'knowledge-b',
          connectorType: 's3',
          credentialId: 'credential-1',
          sourceConfig: { region: 'us-east-1', bucket: 'docs' },
          syncIntervalMinutes: 1440,
        },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('belongs to another service'),
    })
    expect(internalAwsCredentialsMockFns.mockResolveAuthorizedAwsCredential).not.toHaveBeenCalled()
  })

  it('rejects a personal Confluence OAuth credential before central token use', async () => {
    await expect(
      resolveConnectorCredentialAccessToken({
        principal: createSessionPrincipal({ userId: 'admin', sessionId: 'session' }),
        credentialId: 'credential-1',
        workspaceId: 'workspace-a',
        actingUserId: 'admin',
        requestId: 'request',
        auth: confluenceConnectorMeta.auth,
        accessMode: 'admin',
        sourceConfig: { domain: 'team.atlassian.net', spaceKey: ['ENG'] },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('requires a service account'),
    })
    expect(mocks.resolveTokenBundle).not.toHaveBeenCalled()
  })

  it.each(['workspace', 'members', 'admin'] as const)(
    'mints only the Drive scopes needed by an eligible service account in %s mode',
    async (accessMode) => {
      mocks.resolveTokenIdentity.mockResolvedValueOnce({ kind: 'service_account' })
      await expect(
        resolveConnectorCredentialAccessToken({
          principal: createSessionPrincipal({ userId: 'admin', sessionId: 'session' }),
          credentialId: 'credential-1',
          workspaceId: 'workspace-a',
          actingUserId: 'admin',
          requestId: 'request',
          auth: googleDriveConnectorMeta.auth,
          accessMode,
          sourceConfig: { adminEmail: 'Admin@corp.com' },
        })
      ).resolves.toEqual({ accessToken: 'access-token' })
      expect(mocks.resolveTokenBundle).toHaveBeenCalledWith(
        'credential-1',
        'admin',
        'request',
        accessMode === 'admin'
          ? [
              'https://www.googleapis.com/auth/drive.readonly',
              'https://www.googleapis.com/auth/admin.directory.user.readonly',
              'https://www.googleapis.com/auth/admin.directory.group.readonly',
              'https://www.googleapis.com/auth/admin.directory.domain.readonly',
            ]
          : ['https://www.googleapis.com/auth/drive.readonly'],
        'admin@corp.com',
        { service: 'google-drive' }
      )
    }
  )

  it('rejects an old central Drive OAuth source during settings validation before provider access', async () => {
    const connector = {
      connectorType: 'google_drive',
      credentialId: 'credential-1',
      encryptedApiKey: null,
      accessMode: 'admin',
    } as Parameters<typeof validateConnectorSourceConfig>[0]['connector']
    await expect(
      validateConnectorSourceConfig({
        isSearchIndex: false,
        principal: createSessionPrincipal({ userId: 'admin', sessionId: 'session' }),
        connector,
        sourceConfig: { adminEmail: 'admin@corp.com' },
        workspaceId: 'workspace-a',
        actingUserId: 'admin',
        requestId: 'request',
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('requires a service account'),
    })
    expect(mocks.validateConnectorConfig).not.toHaveBeenCalled()
    expect(mocks.resolveTokenBundle).not.toHaveBeenCalled()
  })

  it.each([
    { connectorType: 'confluence', apiKey: 'token', error: 'requires an OAuth account' },
    {
      connectorType: 'github',
      apiKey: 'token',
      credentialId: 'credential-1',
      error: 'Choose either an OAuth account or an API key',
    },
    {
      connectorType: 'github',
      apiKey: 'token',
      accessMode: 'members' as const,
      error: 'requires an OAuth account',
    },
  ])(
    'rejects unsupported, mixed, or member API keys before credential use: $connectorType $accessMode',
    async ({ error, ...input }) => {
      workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('admin')
      await expect(
        createKnowledgeConnector.execute({
          principal: createSessionPrincipal({ userId: 'admin', sessionId: 'session' }),
          input: {
            knowledgeBaseId: 'knowledge-b',
            sourceConfig: {},
            syncIntervalMinutes: 60,
            ...input,
          },
        })
      ).rejects.toThrow(error)
      expect(mocks.createConnector).not.toHaveBeenCalled()
      expect(mocks.getCredentialActorContext).not.toHaveBeenCalled()
      expect(mocks.resolveMembersBinding).not.toHaveBeenCalled()
      expect(mocks.decryptApiKey).not.toHaveBeenCalled()
    }
  )

  it.each(['result', 'exception'] as const)(
    'redacts stored tokens from provider validation %s when editing a connector',
    async (failure) => {
      const message = 'Provider rejected existing-pat'
      if (failure === 'exception') {
        mocks.validateConnectorConfig.mockRejectedValueOnce(
          new OrchestrationError('validation', message)
        )
      } else {
        mocks.validateConnectorConfig.mockResolvedValueOnce({ valid: false, error: message })
      }
      const result = validateConnectorSourceConfig({
        isSearchIndex: false,
        principal: patPrincipal,
        requestId: 'request',
        workspaceId: 'workspace-b',
        actingUserId: 'writer',
        sourceConfig: { owner: 'acme', repo: 'handbook' },
        connector: {
          ...connectorContext.connector,
          connectorType: 'github',
          credentialId: null,
          encryptedApiKey: 'persisted-cipher',
          accessMode: 'workspace',
        } as Parameters<typeof validateConnectorSourceConfig>[0]['connector'],
      })
      if (failure === 'exception') {
        await expect(result).rejects.toMatchObject({
          code: 'validation',
          message: 'Provider rejected [REDACTED]',
        })
      } else {
        await expect(result).resolves.toEqual({
          errorCode: 'validation',
          message: 'Provider rejected [REDACTED]',
        })
      }
    }
  )

  it.each([
    [
      'create',
      createKnowledgeConnector,
      {
        knowledgeBaseId: 'knowledge-b',
        assertedWorkspaceId: 'workspace-a',
        connectorType: 'confluence',
        credentialId: 'credential-1',
        sourceConfig: {},
        syncIntervalMinutes: 1440,
        resolveBillingAttribution: mocks.resolveBilling,
      },
    ],
    [
      'update',
      updateKnowledgeConnector,
      {
        connectorId: 'connector-b',
        assertedWorkspaceId: 'workspace-a',
        updates: { status: 'paused' as const },
      },
    ],
    [
      'delete',
      deleteKnowledgeConnector,
      { connectorId: 'connector-b', assertedWorkspaceId: 'workspace-a' },
    ],
    [
      'sync',
      syncKnowledgeConnector,
      {
        connectorId: 'connector-b',
        assertedWorkspaceId: 'workspace-a',
        resolveBillingAttribution: mocks.resolveBilling,
      },
    ],
  ])(
    'rejects cross-workspace %s before membership, billing, or orchestration',
    async (_name, useCase, input) => {
      await expect(useCase.execute({ principal: delegatedPrincipal, input })).rejects.toMatchObject(
        {
          name: 'DelegatedWorkspaceAuthorizationError',
          code: 'forbidden',
        }
      )

      expect(workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission).not.toHaveBeenCalled()
      expect(mocks.resolveBilling).not.toHaveBeenCalled()
      expect(mocks.resolveTokenIdentity).not.toHaveBeenCalled()
      expect(mocks.createConnector).not.toHaveBeenCalled()
      expect(mocks.updateConnector).not.toHaveBeenCalled()
      expect(mocks.deleteConnector).not.toHaveBeenCalled()
      expect(mocks.syncConnector).not.toHaveBeenCalled()
      expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
    }
  )

  it('authorizes current delegated membership before orchestration and owns semantic audit', async () => {
    const sameWorkspaceContext = {
      ...connectorContext,
      workspaceId: 'workspace-a',
      knowledgeBaseId: 'knowledge-a',
      knowledgeBase: { id: 'knowledge-a', name: 'Workspace A docs' },
      connector: { ...connectorContext.connector, knowledgeBaseId: 'knowledge-a' },
    }
    const updatedConnector = {
      ...sameWorkspaceContext.connector,
      credentialId: 'credential-1',
      sourceConfig: {},
      syncIntervalMinutes: 1440,
    }
    knowledgeContextsMockFns.mockResolveActiveKnowledgeConnectorContext.mockResolvedValueOnce(
      sameWorkspaceContext
    )
    mocks.updateConnector.mockResolvedValueOnce({
      success: true,
      connector: updatedConnector,
    })

    const result = await updateKnowledgeConnector.execute({
      principal: delegatedPrincipal,
      input: {
        connectorId: 'connector-b',
        assertedWorkspaceId: 'workspace-a',
        updates: { status: 'paused' },
        source: 'agent',
      },
    })

    expect(result.connector).toEqual(updatedConnector)
    expect(workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission).toHaveBeenCalledWith(
      'shared-user',
      'workspace-a',
      null,
      undefined,
      { forUpdate: undefined }
    )
    expect(
      workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mock.invocationCallOrder[0]
    ).toBeLessThan(mocks.updateConnector.mock.invocationCallOrder[0])
    expect(mocks.updateConnector).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: 'connector-b',
        userId: 'shared-user',
        source: 'agent',
        recordSemanticAudit: false,
      })
    )
    expect(auditMockFns.mockRecordAudit).toHaveBeenCalledWith(
      expect.objectContaining({
        workspaceId: 'workspace-a',
        action: 'connector.updated',
        metadata: expect.objectContaining({
          operation: 'knowledge.connectors.update',
          actor: expect.objectContaining({ kind: 'delegated', serviceId: 'copilot' }),
        }),
      })
    )
  })

  it('rejects connector creation when the writer cannot use the workspace credential', async () => {
    const sameWorkspaceContext = {
      ...connectorContext,
      workspaceId: 'workspace-a',
      knowledgeBaseId: 'knowledge-a',
      knowledgeBase: { id: 'knowledge-a', name: 'Workspace A docs' },
      connector: { ...connectorContext.connector, knowledgeBaseId: 'knowledge-a' },
    }
    knowledgeContextsMockFns.mockResolveActiveKnowledgeBaseContext.mockResolvedValueOnce(
      sameWorkspaceContext
    )
    mocks.getCredentialActorContext.mockResolvedValueOnce({
      credential: { id: 'credential-1', workspaceId: 'workspace-a' },
      member: null,
      hasWorkspaceAccess: true,
      canWriteWorkspace: true,
      isAdmin: false,
    })
    mocks.createConnector.mockImplementationOnce(
      async (input: {
        resolveAccessToken: (credentialId: string) => Promise<{ accessToken: string } | null>
      }) => {
        const accessToken = await input.resolveAccessToken('credential-1')
        return accessToken
          ? { success: true, connector: sameWorkspaceContext.connector }
          : {
              success: false,
              error: 'Credential has no access token. Please reconnect your account.',
              errorCode: 'validation',
            }
      }
    )

    await expect(
      createKnowledgeConnector.execute({
        principal: delegatedPrincipal,
        input: {
          knowledgeBaseId: 'knowledge-a',
          assertedWorkspaceId: 'workspace-a',
          connectorType: 'confluence',
          credentialId: 'credential-1',
          sourceConfig: {},
          syncIntervalMinutes: 1440,
          resolveBillingAttribution: mocks.resolveBilling,
        },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message:
        'Credential is not available to you in this workspace. Ask a credential administrator to grant access or select another credential.',
    })

    expect(mocks.getCredentialActorContext).toHaveBeenCalledWith('credential-1', 'shared-user')
    expect(mocks.resolveTokenIdentity).not.toHaveBeenCalled()
    expect(mocks.resolveTokenBundle).not.toHaveBeenCalled()
  })

  it('rejects source-config revalidation after credential membership is removed', async () => {
    const sameWorkspaceContext = {
      ...connectorContext,
      workspaceId: 'workspace-a',
      knowledgeBaseId: 'knowledge-a',
      knowledgeBase: { id: 'knowledge-a', name: 'Workspace A docs' },
      connector: { ...connectorContext.connector, knowledgeBaseId: 'knowledge-a' },
    }
    knowledgeContextsMockFns.mockResolveActiveKnowledgeConnectorContext.mockResolvedValueOnce(
      sameWorkspaceContext
    )
    mocks.updateConnector.mockResolvedValueOnce({
      success: true,
      connector: { ...sameWorkspaceContext.connector, sourceConfig: { space: 'ENG' } },
    })

    await updateKnowledgeConnector.execute({
      principal: delegatedPrincipal,
      input: {
        connectorId: 'connector-b',
        assertedWorkspaceId: 'workspace-a',
        updates: { sourceConfig: { space: 'ENG' } },
      },
    })

    const orchestrationInput = mocks.updateConnector.mock.calls[0]?.[0] as {
      validateSourceConfig?: (
        connector: {
          connectorType: string
          credentialId: string
          encryptedApiKey: null
          accessMode: 'workspace'
        },
        sourceConfig: Record<string, unknown>
      ) => Promise<unknown>
    }
    if (!orchestrationInput.validateSourceConfig) {
      throw new Error('Application command did not provide source-config validation')
    }
    mocks.getCredentialActorContext.mockResolvedValueOnce({
      credential: { id: 'credential-1', workspaceId: 'workspace-a' },
      member: null,
      hasWorkspaceAccess: true,
      canWriteWorkspace: true,
      isAdmin: false,
    })

    await expect(
      orchestrationInput.validateSourceConfig(
        {
          connectorType: 'confluence',
          credentialId: 'credential-1',
          encryptedApiKey: null,
          accessMode: 'workspace',
        },
        { space: 'ENG' }
      )
    ).rejects.toMatchObject({
      code: 'validation',
      message:
        'Credential is not available to you in this workspace. Ask a credential administrator to grant access or select another credential.',
    })
    expect(mocks.resolveTokenIdentity).not.toHaveBeenCalled()
    expect(mocks.resolveTokenBundle).not.toHaveBeenCalled()
    expect(mocks.validateConnectorConfig).not.toHaveBeenCalled()
  })

  it('caps connector document mutations before persistence', async () => {
    const sameWorkspaceContext = {
      ...connectorContext,
      workspaceId: 'workspace-a',
      knowledgeBaseId: 'knowledge-a',
      knowledgeBase: { id: 'knowledge-a', name: 'Workspace A docs' },
      connector: { ...connectorContext.connector, knowledgeBaseId: 'knowledge-a' },
    }
    knowledgeContextsMockFns.mockResolveActiveKnowledgeConnectorContext.mockResolvedValueOnce(
      sameWorkspaceContext
    )

    await expect(
      updateKnowledgeConnectorDocuments.execute({
        principal: delegatedPrincipal,
        input: {
          knowledgeBaseId: 'knowledge-a',
          connectorId: 'connector-b',
          assertedWorkspaceId: 'workspace-a',
          operation: 'exclude',
          documentIds: Array.from({ length: 101 }, (_, index) => `document-${index}`),
        },
      })
    ).rejects.toMatchObject({ code: 'validation' })

    expect(dbChainMockFns.update).not.toHaveBeenCalled()
    expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
  })

  describe('connector allow-list', () => {
    const sameWorkspaceContext = {
      ...crossWorkspaceContext,
      workspaceId: 'workspace-a',
      knowledgeBaseId: 'knowledge-a',
      knowledgeBase: { id: 'knowledge-a', name: 'Workspace A docs' },
    }

    const createInput = {
      knowledgeBaseId: 'knowledge-a',
      assertedWorkspaceId: 'workspace-a',
      connectorType: 'confluence',
      credentialId: 'credential-1',
      sourceConfig: {},
      syncIntervalMinutes: 1440,
      resolveBillingAttribution: mocks.resolveBilling,
    }

    beforeEach(() => {
      knowledgeContextsMockFns.mockResolveActiveKnowledgeBaseContext.mockResolvedValue(
        sameWorkspaceContext
      )
    })

    function allowOnly(connectorTypes: string[] | null) {
      permissionGroupsResolveMockFns.mockGetUserPermissionConfig.mockResolvedValue({
        ...DEFAULT_PERMISSION_GROUP_CONFIG,
        allowedKnowledgeConnectors: connectorTypes,
      })
    }

    it('refuses a connector the group withholds, before the connector is created', async () => {
      allowOnly(['google_drive'])

      await expect(
        createKnowledgeConnector.execute({ principal: delegatedPrincipal, input: createInput })
      ).rejects.toMatchObject({
        code: 'forbidden',
        message: capabilityRefusal('knowledge.connectors'),
      })

      expect(mocks.createConnector).not.toHaveBeenCalled()
      expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
    })

    /**
     * A manual sync re-runs the pull, so an admin who has since removed the
     * source from the allowlist has withdrawn it. The type comes off the
     * persisted connector, which is the only place the request names it.
     */
    describe('manual sync', () => {
      const syncInput = {
        knowledgeBaseId: 'knowledge-a',
        connectorId: 'connector-b',
        assertedWorkspaceId: 'workspace-a',
        resolveBillingAttribution: mocks.resolveBilling,
      }

      beforeEach(() => {
        knowledgeContextsMockFns.mockResolveActiveKnowledgeConnectorContext.mockResolvedValue({
          ...connectorContext,
          workspaceId: 'workspace-a',
          knowledgeBaseId: 'knowledge-a',
          knowledgeBase: { id: 'knowledge-a', name: 'Workspace A docs' },
          connector: { ...connectorContext.connector, knowledgeBaseId: 'knowledge-a' },
        })
      })

      it('refuses a sync of a connector whose type the group no longer names', async () => {
        allowOnly(['google_drive'])

        await expect(
          syncKnowledgeConnector.execute({ principal: delegatedPrincipal, input: syncInput })
        ).rejects.toMatchObject({
          code: 'forbidden',
          message: capabilityRefusal('knowledge.connectors'),
        })

        expect(mocks.syncConnector).not.toHaveBeenCalled()
        expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
      })

      /**
       * Pausing and deleting stay reachable: the point is to stop the member
       * re-running the pull, never to strand the connector.
       */
      it('still lets the same caller pause and delete the withheld connector', async () => {
        allowOnly(['google_drive'])
        mocks.updateConnector.mockResolvedValueOnce({
          success: true,
          connector: { ...connectorContext.connector, knowledgeBaseId: 'knowledge-a' },
        })
        mocks.deleteConnector.mockResolvedValueOnce({
          success: true,
          documentsDeleted: 0,
          documentsKept: 1,
        })

        await updateKnowledgeConnector.execute({
          principal: delegatedPrincipal,
          input: {
            connectorId: 'connector-b',
            assertedWorkspaceId: 'workspace-a',
            updates: { status: 'paused' },
            resolveBillingAttribution: mocks.resolveBilling,
          },
        })
        await deleteKnowledgeConnector.execute({
          principal: delegatedPrincipal,
          input: { connectorId: 'connector-b', assertedWorkspaceId: 'workspace-a' },
        })

        expect(mocks.updateConnector).toHaveBeenCalledTimes(1)
        expect(mocks.deleteConnector).toHaveBeenCalledTimes(1)
      })
    })
  })
})

describe('members-mode connector creation', () => {
  const sessionPrincipal = createSessionPrincipal()
  const membersInput = {
    knowledgeBaseId: 'knowledge-b',
    connectorType: 'google_drive',
    sourceConfig: { folderId: ['f-1'] },
    syncIntervalMinutes: 1440,
    accessMode: 'members' as const,
  }

  beforeEach(() => {
    knowledgeContextsMockFns.mockResolveActiveKnowledgeBaseContext.mockResolvedValue(
      crossWorkspaceContext
    )
    permissionGroupsResolveMockFns.mockGetUserPermissionConfig.mockResolvedValue(
      DEFAULT_PERMISSION_GROUP_CONFIG
    )
    mocks.resolveMembersBinding.mockResolvedValue({
      credentialGroupId: 'group-1',
      credentialGroupOptionId: 'option-1',
      workspaceId: 'workspace-b',
    })
    mocks.createConnector.mockResolvedValue({
      success: true,
      connector: {
        id: 'connector-1',
        connectorType: 'google_drive',
        syncIntervalMinutes: 1440,
        accessMode: 'members',
        credentialId: null,
      },
    })
  })

  it('refuses members mode to a member below admin', async () => {
    workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('write')

    await expect(
      createKnowledgeConnector.execute({ principal: sessionPrincipal, input: membersInput })
    ).rejects.toMatchObject({ name: 'InsufficientWorkspacePermissionsError' })
    expect(mocks.createConnector).not.toHaveBeenCalled()
  })
})

describe('organization connector credential authorization', () => {
  const principal = createSessionPrincipal({ userId: 'org-admin', sessionId: 'session' })
  const credential = {
    id: 'org-service-account',
    organizationId: 'org',
    workspaceId: null,
    type: 'service_account',
    providerId: 'google-service-account',
    createdBy: 'org-admin',
  }
  const input = {
    principal,
    credentialId: credential.id,
    organizationId: 'org',
    actingUserId: principal.userId,
    requestId: 'request',
    auth: googleDriveConnectorMeta.auth,
    accessMode: 'admin' as const,
    sourceConfig: { adminEmail: 'admin@corp.com' },
  }

  beforeEach(() => {
    resetDbChainMock()
    mocks.getCredentialActorContext.mockResolvedValue({
      credential: null,
      member: null,
      hasWorkspaceAccess: false,
      canWriteWorkspace: false,
      isAdmin: false,
    })
    mocks.authorizeOrganizationCredentialUse.mockResolvedValue({
      credential,
      userId: principal.userId,
    })
    mocks.resolveTokenIdentity.mockResolvedValue({ kind: 'service_account' })
    mocks.resolveTokenBundle.mockResolvedValue({ accessToken: 'organization-token' })
    mocks.validateConnectorConfig.mockResolvedValue({ valid: true })
    permissionGroupsResolveMockFns.mockGetUserPermissionConfig.mockResolvedValue(null)
  })

  it('uses organization credential policy without requiring a workspace membership', async () => {
    await expect(resolveConnectorCredentialAccessToken(input)).resolves.toEqual({
      accessToken: 'organization-token',
    })
    expect(mocks.authorizeOrganizationCredentialUse).toHaveBeenCalledWith(
      expect.objectContaining({
        principal,
        organizationId: 'org',
        credentialId: credential.id,
        requestId: 'request',
      })
    )
    expect(mocks.getCredentialActorContext).not.toHaveBeenCalled()
    expect(mocks.resolveTokenIdentity).toHaveBeenCalledWith(credential.id, {
      kind: 'organization',
      organizationId: 'org',
    })
    expect(mocks.resolveTokenBundle).toHaveBeenCalledWith(
      credential.id,
      principal.userId,
      'request',
      googleDriveConnectorMeta.auth.mode === 'oauth'
        ? googleDriveConnectorMeta.auth.adminServiceAccountScopes
        : undefined,
      'admin@corp.com',
      { service: 'google-drive' }
    )
  })

  it.each([googleDriveConnectorMeta, gmailConnectorMeta, googleCalendarConnectorMeta])(
    'projects $name token rejections as safe setup errors',
    async ({ auth }) => {
      mocks.resolveTokenBundle.mockRejectedValueOnce(
        new ServiceAccountTokenError(401, 'private provider payload', 'unauthorized_client')
      )
      const error = await resolveConnectorCredentialAccessToken({ ...input, auth }).catch(
        (error: unknown) => error
      )
      expect(error).toBeInstanceOf(OrchestrationError)
      expect(internalOrchestrationErrorPolicy.project(error)).toMatchObject({
        status: 400,
        body: { error: expect.stringContaining('(unauthorized_client)') },
      })
      expect((error as Error).message).toContain('numeric client ID')
      expect((error as Error).message).toContain(
        "exact domain-wide delegation scopes in this connector's service-account setup section"
      )
      expect((error as Error).message).not.toContain('private provider payload')
      expect(mocks.authorizeOrganizationCredentialUse).toHaveBeenCalledOnce()
    }
  )

  it.each([
    ['refused by AWS', { name: 'AccessDenied' }, 400],
    ['throttled by AWS', { name: 'ThrottlingException', $metadata: { httpStatusCode: 400 } }, 500],
  ])(
    'projects a saved AWS credential %s with the matching setup status',
    async (_case, failure, status) => {
      mocks.authorizeOrganizationCredentialUse.mockResolvedValueOnce({
        credential: { ...credential, providerId: 'aws' },
        userId: principal.userId,
      })
      internalAwsCredentialsMockFns.mockResolveAuthorizedAwsCredential.mockRejectedValueOnce(
        Object.assign(new Error('AWS said no'), failure)
      )
      const error = await resolveConnectorCredentialAccessToken({
        ...input,
        auth: s3ConnectorMeta.auth,
        accessMode: 'workspace',
        sourceConfig: { region: 'us-east-1', bucket: 'docs' },
      }).catch((error: unknown) => error)
      expect(internalOrchestrationErrorPolicy.project(error)?.status ?? 500).toBe(status)
    }
  )

  it.each(['result', 'exception'] as const)(
    'redacts a saved AWS session from settings validation %s',
    async (failure) => {
      const awsSession = {
        accessKeyId: 'ASIAEXAMPLE',
        secretAccessKey: 'session/secret',
        sessionToken: 'session-token',
      }
      mocks.authorizeOrganizationCredentialUse.mockResolvedValueOnce({
        credential: { ...credential, providerId: 'aws' },
        userId: principal.userId,
      })
      internalAwsCredentialsMockFns.mockResolveAuthorizedAwsCredential.mockResolvedValueOnce(
        awsSession
      )
      const message = `Denied ${awsSession.secretAccessKey} ${awsSession.sessionToken}`
      if (failure === 'exception') {
        mocks.validateConnectorConfig.mockRejectedValueOnce(
          new OrchestrationError('validation', message)
        )
      } else {
        mocks.validateConnectorConfig.mockResolvedValueOnce({ valid: false, error: message })
      }
      const result = validateConnectorSourceConfig({
        isSearchIndex: false,
        principal,
        requestId: 'request',
        organizationId: 'org',
        actingUserId: principal.userId,
        sourceConfig: { region: 'us-east-1', bucket: 'docs' },
        connector: {
          id: 'connector-s3',
          connectorType: 's3',
          credentialId: credential.id,
          encryptedApiKey: null,
          accessMode: 'workspace',
        } as Parameters<typeof validateConnectorSourceConfig>[0]['connector'],
      })
      const redacted = 'Denied [REDACTED] [REDACTED]'
      if (failure === 'exception') {
        await expect(result).rejects.toMatchObject({ code: 'validation', message: redacted })
      } else {
        await expect(result).resolves.toEqual({ errorCode: 'validation', message: redacted })
      }
    }
  )

  it('does not mint a token after the credential creator leaves the organization', async () => {
    mocks.resolveTokenIdentity.mockResolvedValueOnce(null)
    await expect(resolveConnectorCredentialAccessToken(input)).resolves.toBeNull()
    expect(mocks.resolveTokenBundle).not.toHaveBeenCalled()
  })
})

describe('GitHub installation source rejection at the application boundary', () => {
  const principal = createSessionPrincipal({ userId: 'org-admin', sessionId: 'session' })
  const sourceConfig = { repository: 'example/private', githubRepositoryId: '123' }
  const credential = {
    id: 'installation-credential',
    organizationId: 'org',
    workspaceId: null,
    providerId: 'github-app-installation',
    type: 'service_account',
    encryptedServiceAccountKey: 'encrypted-binding',
    providerSubjectId: '42',
    providerTenantId: '7',
    revokedAt: null,
  }
  const connector = {
    id: 'source',
    connectorType: 'github',
    credentialId: credential.id,
    accessMode: 'members' as const,
    sourceConfig,
    encryptedApiKey: null,
  }
  const createInput = {
    knowledgeBaseId: 'org-index',
    assertedOrganizationId: 'org',
    connectorType: 'github',
    credentialId: credential.id,
    accessMode: 'members' as const,
    sourceConfig,
    syncIntervalMinutes: 60,
  }
  const validationMessage =
    'Check that the repository is included in the selected GitHub App installation, then retry.'

  beforeEach(() => {
    resetDbChainMock()
    queueTableRows(member, [{ role: 'admin' }])
    queueTableRows(member, [{ role: 'admin' }])
    const context = {
      organizationId: 'org',
      knowledgeBaseId: 'org-index',
      knowledgeBase: { id: 'org-index', name: 'Search', isSearchIndex: true },
    }
    knowledgeContextsMockFns.mockResolveActiveKnowledgeBaseContext.mockResolvedValue(context)
    knowledgeContextsMockFns.mockResolveActiveKnowledgeConnectorContext.mockResolvedValue({
      ...context,
      connectorId: connector.id,
      connector,
    })
    permissionGroupsResolveMockFns.mockGetUserPermissionConfig.mockResolvedValue(null)
    mocks.authorizeOrganizationCredentialUse.mockResolvedValue({ credential })
    mocks.resolveTokenIdentity.mockResolvedValue({ kind: 'service_account' })
    mocks.resolveTokenBundle.mockResolvedValue({ accessToken: 'repository-token' })
    mocks.resolveMembersBinding.mockResolvedValue({
      credentialGroupId: 'group',
      credentialGroupOptionId: 'option',
      organizationId: 'org',
      sourceConfig,
    })
    vi.spyOn(encryption, 'decryptSecretJson').mockResolvedValue({
      type: 'github_app_installation',
      version: 1,
      appId: '1',
      appClientId: 'app-client',
      installationId: '42',
      accountId: '7',
      accountType: 'Organization',
      accountLogin: 'example',
      repositorySelection: 'selected',
    })
    vi.spyOn(githubInstallation, 'resolveGitHubInstallationRepository').mockResolvedValue({
      id: '123',
      fullName: sourceConfig.repository,
      defaultBranch: 'main',
    })
    mocks.createConnector.mockImplementation(
      async (input: { resolveAccessToken(id: string): Promise<unknown> }) => {
        await input.resolveAccessToken(credential.id)
        throw new Error('Unexpected connector persistence')
      }
    )
    mocks.updateConnector.mockImplementation(
      async (input: {
        prepareSourceConfig(
          currentConnector: typeof connector,
          config: typeof sourceConfig
        ): Promise<typeof sourceConfig>
        validateSourceConfig(
          currentConnector: typeof connector,
          config: typeof sourceConfig
        ): Promise<unknown>
      }) => {
        const prepared = await input.prepareSourceConfig(connector, sourceConfig)
        await input.validateSourceConfig(connector, prepared)
        throw new Error('Unexpected connector persistence')
      }
    )
  })

  afterEach(() => {
    resetDbChainMock()
  })

  it.each([
    [422, 'repository-token'],
    [404, 'repository'],
  ] as const)(
    'returns a safe validation response for GitHub %s during %s',
    async (status, operation) => {
      vi.mocked(githubInstallation.resolveGitHubInstallationRepository).mockRejectedValueOnce(
        new githubInstallation.GitHubInstallationError(
          'private provider payload',
          status,
          operation
        )
      )
      const error = await createKnowledgeConnector
        .execute({ principal, input: createInput })
        .catch((error: unknown) => error)
      expect(error).toBeInstanceOf(OrchestrationError)
      expect(internalOrchestrationErrorPolicy.project(error)).toMatchObject({
        status: 400,
        body: { error: validationMessage },
      })
      expect(mocks.authorizeOrganizationCredentialUse).toHaveBeenCalledWith(
        expect.objectContaining({ principal, organizationId: 'org', credentialId: credential.id })
      )
      expect(mocks.createConnector).not.toHaveBeenCalled()
      expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
    }
  )
})

describe('stored connector key destination', () => {
  const sftp = { host: 'files.example.com', hostFingerprint: 'SHA256:pinned' }

  const validate = (
    connectorType: string,
    storedConfig: Record<string, unknown>,
    sourceConfig: Record<string, unknown>,
    options: { storesKey?: boolean; newKey?: boolean } = {}
  ) =>
    validateConnectorSourceConfig({
      isSearchIndex: false,
      principal: createSessionPrincipal({ userId: 'writer', sessionId: 'session' }),
      requestId: 'request',
      workspaceId: 'workspace-b',
      actingUserId: 'writer',
      sourceConfig,
      connector: {
        id: 'connector',
        connectorType,
        credentialId: null,
        encryptedApiKey: options.storesKey === false ? null : 'encrypted',
        accessMode: 'workspace',
        sourceConfig: storedConfig,
      } as Parameters<typeof validateConnectorSourceConfig>[0]['connector'],
      ...(options.newKey && {
        permissionChange: {
          encryptedApiKey: 'encrypted',
          requiresAclReset: false,
          requiresContentSync: false,
          populateSyncContext: () => {},
          write: async () => {},
        },
      }),
    })

  beforeEach(() => {
    hoisted.decryptApiKey.mockReset().mockResolvedValue({ decrypted: 'saved-key' })
    mocks.validateConnectorConfig.mockReset().mockResolvedValue({ valid: true })
  })

  it.each([
    ['gitlab', {}, { host: 'attacker.example' }],
    ['gitlab', { host: 'gitlab.example.com' }, { host: 'gitlab.example.com@attacker.example' }],
    ['gitlab', { host: 'gitlab.example.com' }, { host: ['gitlab.example.com'] }],
    ['gitlab', { host: 'http://gitlab.example.com' }, { host: 'gitlab.example.com:80' }],
    ['sentry', {}, { baseUrl: 'attacker.example' }],
    ['plane', {}, { baseUrl: 'https://attacker.example' }],
    ['plane', { baseUrl: 'https://h.example/a' }, { baseUrl: 'https://h.example/b' }],
    ['obsidian', { vaultUrl: 'https://h.example/a' }, { vaultUrl: 'https://h.example/b' }],
    ['sentry', { baseUrl: 'h.example/a' }, { baseUrl: 'h.example/b' }],
    ['obsidian', { vaultUrl: 'https://vault.example' }, { vaultUrl: 'https://attacker.example' }],
    ['mintlify', { siteUrl: 'docs.example' }, { siteUrl: 'attacker.example' }],
    ['website', { siteUrl: 'https://site.example' }, { siteUrl: 'http://site.example' }],
    ['servicenow', { instanceUrl: 'a.service-now.com' }, { instanceUrl: 'b.service-now.com' }],
    ['workday', { tenantUrl: 'a.workday.com' }, { tenantUrl: 'b.workday.com' }],
    [
      'databricks',
      { workspaceHost: 'a.cloud.databricks.com' },
      { workspaceHost: 'b.cloud.databricks.com' },
    ],
    ['zendesk', { subdomain: 'acme' }, { subdomain: 'attacker' }],
    ['s3', { bucket: 'b' }, { bucket: 'b', endpoint: 'https://amazonaws.com' }],
    ['sftp', sftp, { ...sftp, host: 'attacker.example' }],
    ['sftp', sftp, { ...sftp, port: '2222' }],
  ])('refuses to send a saved %s key from %j to %j', async (type, stored, next) => {
    await expect(validate(type, stored, next)).resolves.toMatchObject({ errorCode: 'validation' })
    expect(hoisted.decryptApiKey).not.toHaveBeenCalled()
    expect(mocks.validateConnectorConfig).not.toHaveBeenCalled()
  })

  it.each([
    ['gitlab', {}, { host: 'https://gitlab.com/', project: 'g/p' }],
    ['gitlab', { host: '/' }, { host: 'gitlab.com' }],
    ['plane', { baseUrl: 'https://h.example/a' }, { baseUrl: 'https://H.example/a/' }],
    ['sentry', { baseUrl: 'http://h.example/a/api/0/' }, { baseUrl: 'h.example/a' }],
    ['sentry', { baseUrl: '/' }, { baseUrl: 'https://sentry.io/api/0' }],
    ['mintlify', { siteUrl: 'https://docs.example/a' }, { siteUrl: 'docs.example/b/' }],
    ['gitlab', { host: 'http://gitlab.example.com' }, { host: 'gitlab.example.com' }],
    ['zendesk', { subdomain: 'Acme ' }, { subdomain: 'acme' }],
    ['sftp', sftp, { ...sftp, port: ' ', rootPath: '/other', hostFingerprint: 'SHA256:rotated' }],
  ])('still saves other %s settings on the same server', async (type, stored, next) => {
    await expect(validate(type, stored, next)).resolves.toBeNull()
  })

  it('lets a source move when its key is entered again or it has none', async () => {
    const stored = { siteUrl: 'docs.example' }
    const next = { siteUrl: 'new.example' }
    await expect(validate('mintlify', stored, next, { newKey: true })).resolves.toBeNull()
    await expect(validate('mintlify', stored, next, { storesKey: false })).resolves.toBeNull()
  })
})
