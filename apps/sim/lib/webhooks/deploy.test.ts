import { account, credential, webhook, workflowDeploymentVersion } from '@sim/db/schema'
import {
  createMockRequest,
  dbChainMockFns,
  queueTableRows,
  resetDbChainMock,
  resetEnvFlagsMock,
  resetEnvMock,
  setEnv,
  setEnvFlags,
} from '@sim/testing'
import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing/mocks/auth-oauth-utils.mock'
import { networkConfigMock, networkConfigMockFns } from '@sim/testing/mocks/network-config.mock'
import { triggersMock, triggersMockFns } from '@sim/testing/mocks/triggers.mock'
import {
  createMockWorkspaceApplicationContext,
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { toRecord } from '@sim/utils/object'
import { eq, ne } from 'drizzle-orm'
import { afterAll, beforeEach, describe, expect, it, type Mock, vi } from 'vitest'
import type { SubBlockConfig } from '@/blocks/types'
import type { BlockState } from '@/stores/workflows/workflow/types'

// deploy.ts pulls in the trigger/block/provider registries at module load; none are exercised by
// buildProviderConfig (a pure function), so stub them to keep this unit test fast and isolated.
/**
 * `deploy.ts` reads the registry through `@/blocks`, while the trigger-id resolution it now
 * shares (`@/triggers/webhook-url`) reads the globally mocked `@/blocks/registry`. Point
 * `@/blocks` at that same spy so a test configuring the block config governs the whole path.
 */
vi.mock('@/blocks', async () => ({ getBlock: (await import('@/blocks/registry')).getBlock }))
vi.mock('@/triggers', () => triggersMock)
vi.mock('@/lib/core/network/config.server', () => networkConfigMock)
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@/lib/webhooks/providers', () => ({ getProviderHandler: vi.fn() }))
vi.mock('@/lib/webhooks/provider-subscriptions', () => ({
  activateExternalWebhookSubscription: vi.fn(),
  cleanupExternalWebhook: vi.fn(),
  createExternalWebhookSubscription: vi.fn(),
  hasWebhookConfigChanged: vi.fn(),
}))
vi.mock('@/lib/webhooks/registration-service', () => ({
  prepareStableWebhookRegistrations: vi.fn(),
}))
vi.mock('@/lib/webhooks/utils.server', () => ({
  findConflictingWebhookPathOwner: vi.fn(),
}))
vi.mock('@/lib/webhooks/pending-verification', () => ({
  PendingWebhookVerificationTracker: class {
    register = vi.fn().mockResolvedValue(undefined)
    clearAll = vi.fn().mockResolvedValue(undefined)
  },
}))
const { mockIsDeploymentVersionActive, mockIsDeploymentVersionProtected } = vi.hoisted(() => ({
  mockIsDeploymentVersionActive: vi.fn(),
  mockIsDeploymentVersionProtected: vi.fn(),
}))
vi.mock('@/lib/workflows/persistence/deployment-operations', () => ({
  isDeploymentVersionActive: mockIsDeploymentVersionActive,
  isDeploymentVersionProtectedByCurrentOperation: mockIsDeploymentVersionProtected,
}))

const { mockGetQuickBooksWebhookCredential, mockFetchSlackTeamId } = vi.hoisted(() => ({
  mockGetQuickBooksWebhookCredential: vi.fn(),
  mockFetchSlackTeamId: vi.fn(),
}))
vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)
vi.mock('@/lib/webhooks/providers/slack', () => ({
  fetchSlackTeamId: mockFetchSlackTeamId,
}))
vi.mock('@/lib/webhooks/quickbooks-credentials', () => ({
  buildQuickBooksWebhookRoutingKey: (appKey: string, realmId: string) => `${appKey}:${realmId}`,
  getQuickBooksWebhookClientConfigByCredentialId: mockGetQuickBooksWebhookCredential,
}))

import { resolveCurrentOutboundRoute } from '@/lib/core/network/context.server'
import { OutboundRoutingError } from '@/lib/core/network/routing'
import { EGRESS_UNAVAILABLE_MESSAGE } from '@/lib/core/orchestration/types'
import {
  buildProviderConfig,
  cleanupInactiveDeploymentWebhooks,
  prepareStableTriggerWebhooksForDeploy,
  resolveTriggerCredentialId,
  resolveWebhookConfigForBlock,
  saveTriggerWebhooksForDeploy,
} from '@/lib/webhooks/deploy'
import {
  activateExternalWebhookSubscription,
  cleanupExternalWebhook,
  createExternalWebhookSubscription,
  hasWebhookConfigChanged,
} from '@/lib/webhooks/provider-subscriptions'
import { getProviderHandler } from '@/lib/webhooks/providers'
import { WebhookDeploymentConfigurationError } from '@/lib/webhooks/providers/errors'
import { quickBooksHandler } from '@/lib/webhooks/providers/quickbooks'
import { prepareStableWebhookRegistrations } from '@/lib/webhooks/registration-service'
import { findConflictingWebhookPathOwner } from '@/lib/webhooks/utils.server'
import { getBlock } from '@/blocks'
import { getTrigger } from '@/triggers'

const mockGetSlackBotCredential = authOAuthUtilsMockFns.mockGetSlackBotCredential
const mockResolveOAuthAccountId = authOAuthUtilsMockFns.mockResolveOAuthAccountId
const mockRefreshAccessTokenIfNeeded = authOAuthUtilsMockFns.mockRefreshAccessTokenIfNeeded

vi.mocked(getBlock).mockReturnValue(undefined)
triggersMockFns.mockGetTrigger.mockReturnValue(undefined)
triggersMockFns.mockIsTriggerValid.mockReturnValue(true)

afterAll(() => {
  resetDbChainMock()
  resetEnvMock()
  resetEnvFlagsMock()
})

const trigger = (subBlocks: Partial<SubBlockConfig>[]): { subBlocks: SubBlockConfig[] } => ({
  subBlocks: subBlocks as SubBlockConfig[],
})

const driveTrigger = trigger([
  {
    id: 'triggerCredentials',
    mode: 'trigger',
    canonicalParamId: 'oauthCredential',
    serviceId: 'google-drive',
  },
  { id: 'folderId', mode: 'trigger', canonicalParamId: 'folderId', required: false },
  { id: 'manualFolderId', mode: 'trigger-advanced', canonicalParamId: 'folderId', required: false },
])

const slackTrigger = trigger([
  { id: 'eventType', mode: 'trigger', required: true },
  {
    id: 'customBotCredential',
    mode: 'trigger',
    canonicalParamId: 'botCredential',
    serviceId: 'slack',
    required: true,
  },
  {
    id: 'manualBotCredential',
    mode: 'trigger-advanced',
    canonicalParamId: 'botCredential',
    required: true,
  },
])

const tiktokTrigger = trigger([
  {
    id: 'triggerCredentials',
    mode: 'trigger',
    serviceId: 'tiktok',
    required: true,
  },
])

function makeBlock(
  type: string,
  subBlockValues: Record<string, unknown>,
  canonicalModes?: Record<string, 'basic' | 'advanced'>
): BlockState {
  const subBlocks: Record<string, { value: unknown }> = {}
  for (const [key, value] of Object.entries(subBlockValues)) subBlocks[key] = { value }
  return {
    id: 'block-1',
    type,
    subBlocks,
    ...(canonicalModes ? { data: { canonicalModes } } : {}),
  } as unknown as BlockState
}

beforeEach(() => {
  resetDbChainMock()
  setEnv({ SLACK_SIGNING_SECRET: 'test-secret' })
  setEnvFlags({ isSlackExtendedScopesEnabled: true })
  ;(getProviderHandler as unknown as Mock).mockImplementation((provider: string) =>
    provider === 'quickbooks' ? quickBooksHandler : {}
  )
})

describe('buildProviderConfig canonical collapse', () => {
  it('does not accept subscription cleanup credentials from an authored block', () => {
    const block = makeBlock('google_drive_poller', {
      triggerConfig: {
        previousSubscription: {
          provider: 'slack',
          providerConfig: { credentialId: 'foreign-credential' },
        },
        subscriptionActivationPending: false,
      },
    })
    const { providerConfig } = buildProviderConfig(block, 'google_drive_poller', driveTrigger)
    expect(providerConfig).not.toHaveProperty('previousSubscription')
    expect(providerConfig).not.toHaveProperty('subscriptionActivationPending')
  })

  it('collapses a drift block (stale basic + active advanced via override) to the active value', () => {
    const block = makeBlock(
      'google_drive_poller',
      { folderId: 'STALE', manualFolderId: 'ACTIVE' },
      { folderId: 'advanced' }
    )
    const { providerConfig } = buildProviderConfig(block, 'google_drive_poller', driveTrigger)
    // The canonical key collapses to the active (advanced) value, not the stale basic value.
    expect(providerConfig.folderId).toBe('ACTIVE')
    expect(providerConfig.manualFolderId).toBe('ACTIVE')
  })

  it('honors a basic-mode override even when advanced is populated', () => {
    const block = makeBlock(
      'google_drive_poller',
      { folderId: 'BASIC', manualFolderId: 'ADVANCED' },
      { folderId: 'basic' }
    )
    const { providerConfig } = buildProviderConfig(block, 'google_drive_poller', driveTrigger)
    expect(providerConfig.folderId).toBe('BASIC')
  })

  it('omits the canonical key when the active value is empty (optional field)', () => {
    const block = makeBlock('google_drive_poller', {})
    const { providerConfig } = buildProviderConfig(block, 'google_drive_poller', driveTrigger)
    expect(providerConfig.folderId).toBeUndefined()
  })

  it('collapses the slack bot credential pair under botCredential for the routing branch', () => {
    const block = makeBlock('slack_v2', {
      eventType: 'message',
      customBotCredential: 'cred_bot_1',
    })
    const result = buildProviderConfig(block, 'slack_oauth', slackTrigger)

    expect(result.providerConfig.botCredential).toBe('cred_bot_1')
    expect(result.providerConfig.eventType).toBe('message')
    // The slack trigger has no generic triggerCredentials field — the routing
    // branch resolves botCredential itself.
    expect(result.credentialReference).toBeUndefined()
    expect(result.credentialServiceId).toBeUndefined()
  })

  it('reports a missing required slack bot credential as a missing field', () => {
    const block = makeBlock('slack_v2', { eventType: 'message' })
    const result = buildProviderConfig(block, 'slack_oauth', slackTrigger)

    expect(result.missingFields.length).toBeGreaterThan(0)
  })
})

describe('resolveTriggerCredentialId', () => {
  it('canonicalizes an OAuth service alias at the credential lookup boundary', async () => {
    await resolveTriggerCredentialId('credential-1', 'workspace-1', 'gmail')

    expect(eq).toHaveBeenCalledWith(credential.workspaceId, 'workspace-1')
    expect(eq).toHaveBeenCalledWith(credential.type, 'oauth')
    expect(eq).toHaveBeenCalledWith(credential.providerId, 'google-email')
    expect(eq).toHaveBeenCalledWith(credential.id, 'credential-1')
    expect(eq).toHaveBeenCalledWith(credential.accountId, 'credential-1')
  })

  it('looks up only service accounts of the same service for a service-account trigger', async () => {
    vi.mocked(eq).mockClear()
    await resolveTriggerCredentialId('credential-1', 'workspace-1', 'monaco', 'service-account')

    expect(eq).toHaveBeenCalledWith(credential.workspaceId, 'workspace-1')
    expect(eq).toHaveBeenCalledWith(credential.type, 'service_account')
    expect(eq).toHaveBeenCalledWith(credential.providerId, 'monaco-service-account')
    expect(eq).not.toHaveBeenCalledWith(credential.type, 'oauth')
  })
})

describe('resolveWebhookConfigForBlock — slack_oauth routing', () => {
  const slackTriggerDef = {
    provider: 'slack_app',
    name: 'Slack',
    subBlocks: [
      { id: 'eventType', mode: 'trigger', required: true },
      {
        id: 'customBotCredential',
        mode: 'trigger',
        canonicalParamId: 'botCredential',
        serviceId: 'slack',
        required: true,
      },
      {
        id: 'manualBotCredential',
        mode: 'trigger-advanced',
        canonicalParamId: 'botCredential',
        required: true,
      },
      { id: 'commandFilter', mode: 'trigger', required: false },
    ],
  }

  function resolveSlack(
    values: Record<string, unknown>,
    workflow: Record<string, unknown> = { workspaceId: 'ws-1' }
  ) {
    ;(getBlock as unknown as Mock).mockReturnValue({ category: 'triggers' })
    ;(getTrigger as unknown as Mock).mockReturnValue(slackTriggerDef)
    return resolveWebhookConfigForBlock({
      block: makeBlock('slack_oauth', values),
      blocks: {},
      workflow,
      userId: 'deployer-1',
      requestId: 'req-1',
    })
  }

  it.each([
    'message',
    'app_context_changed',
    'agent_session_stopped',
    'agent_session_title_changed',
  ])('routes custom-bot %s without the native app signing secret', async (eventType) => {
    setEnvFlags({ isSlackExtendedScopesEnabled: false })
    setEnv({ SLACK_SIGNING_SECRET: undefined })
    mockGetSlackBotCredential.mockResolvedValue({
      workspaceId: 'ws-1',
      botToken: 'xoxb-token',
      teamId: 'T123',
      botUserId: 'BUSER',
      signingSecret: 'secret',
    })

    const result = await resolveSlack({ eventType, customBotCredential: 'cred_bot_1' })

    expect(result?.success).toBe(true)
    if (!result?.success) throw new Error('expected success')
    expect(result.config.provider).toBe('slack')
    expect(result.config.routingKey).toBe('cred_bot_1')
    expect(result.config.triggerPath).toBeNull()
    expect(result.config.providerConfig.bot_user_id).toBe('BUSER')
    expect(mockFetchSlackTeamId).not.toHaveBeenCalled()
  })

  it.each([
    ['assistant_thread_started', 'customBotCredential'],
    ['assistant_thread_context_changed', 'customBotCredential'],
    ['assistant_thread_started', 'manualBotCredential'],
    ['assistant_thread_context_changed', 'manualBotCredential'],
  ])('rejects persisted custom-bot %s through %s before deployment', async (eventType, field) => {
    mockGetSlackBotCredential.mockResolvedValue({
      workspaceId: 'ws-1',
      botToken: 'xoxb-token',
      signingSecret: 'secret',
    })

    const result = await resolveSlack({ eventType, [field]: 'cred_bot_1' })

    expect(result?.success).toBe(false)
    if (result?.success) throw new Error('expected failure')
    expect(result?.error).toEqual({
      message:
        'Legacy Assistant events require a native Sim Slack connection. Choose an Agent View event for a custom bot.',
      status: 400,
    })
    expect(mockRefreshAccessTokenIfNeeded).not.toHaveBeenCalled()
    expect(mockFetchSlackTeamId).not.toHaveBeenCalled()
  })

  it('does not validate an identity-less migrated bot for ordinary triggers', async () => {
    mockGetSlackBotCredential.mockResolvedValue({
      workspaceId: 'ws-1',
      botToken: 'xoxb-migrated',
      signingSecret: 'secret',
    })

    const result = await resolveSlack({ eventType: 'message', customBotCredential: 'cred_bot_1' })

    expect(result?.success).toBe(true)
    if (!result?.success) throw new Error('expected success')
    expect(result.config.provider).toBe('slack')
    expect(result.config.routingKey).toBe('cred_bot_1')
    expect(result.config.providerConfig.bot_user_id).toBeUndefined()
    expect(mockFetchSlackTeamId).not.toHaveBeenCalled()
  })

  it("verifies a custom bot's identity through the workflow organization's egress route", async () => {
    networkConfigMockFns.mockIsOutboundRoutingEnabled.mockReturnValue(true)
    workspaceContextMockFns.mockLoadWorkspaceApplicationContext.mockResolvedValue(
      createMockWorkspaceApplicationContext({
        workspaceId: 'ws-1',
        workspaceOrganizationId: 'org-1',
      })
    )
    let routedOrganizationId: string | null | undefined
    networkConfigMockFns.mockResolveOutboundRoute.mockImplementation(async (id) => {
      routedOrganizationId = id
      return { kind: 'direct' }
    })
    mockFetchSlackTeamId.mockImplementation(async () => {
      await resolveCurrentOutboundRoute()
      return { teamId: 'T123', userId: 'BUSER', teamName: undefined }
    })
    mockGetSlackBotCredential.mockResolvedValue({
      workspaceId: 'ws-1',
      botToken: 'xoxb-token',
      signingSecret: 'secret',
    })

    try {
      const result = await resolveSlack({
        eventType: 'reaction_added',
        customBotCredential: 'cred_bot_1',
      })

      expect(result?.success).toBe(true)
      expect(routedOrganizationId).toBe('org-1')
    } finally {
      networkConfigMockFns.mockIsOutboundRoutingEnabled.mockImplementation(() => false)
    }
  })

  it("reports an egress outage during a custom bot's identity check as unavailable", async () => {
    mockFetchSlackTeamId.mockRejectedValue(new OutboundRoutingError('GATEWAY_UNAVAILABLE'))
    mockGetSlackBotCredential.mockResolvedValue({
      workspaceId: 'ws-1',
      botToken: 'xoxb-token',
      signingSecret: 'secret',
    })

    const result = await resolveSlack({
      eventType: 'reaction_added',
      customBotCredential: 'cred_bot_1',
    })

    expect(result?.success).toBe(false)
    if (result?.success) throw new Error('expected failure')
    expect(result?.error).toEqual({ message: EGRESS_UNAVAILABLE_MESSAGE, status: 503 })
  })

  it('rejects a Sim-app credential when extended scopes are disabled', async () => {
    setEnvFlags({ isSlackExtendedScopesEnabled: false })
    mockGetSlackBotCredential.mockResolvedValue(null)
    mockResolveOAuthAccountId.mockResolvedValue({ accountId: 'acct-1' })

    const result = await resolveSlack({ eventType: 'message', customBotCredential: 'cred_oauth_1' })

    expect(result?.success).toBe(false)
    if (result?.success) throw new Error('expected failure')
    expect(result?.error).toEqual({
      message: 'The Sim Slack app trigger is disabled for this deployment. Select a custom bot.',
      status: 400,
    })
    expect(mockRefreshAccessTokenIfNeeded).not.toHaveBeenCalled()
    expect(mockFetchSlackTeamId).not.toHaveBeenCalled()
  })

  it('rejects a custom bot credential from another workspace', async () => {
    mockGetSlackBotCredential.mockResolvedValue({
      workspaceId: 'other-ws',
      botToken: 'xoxb-token',
      teamId: 'T123',
      botUserId: 'BUSER',
      signingSecret: 'secret',
    })

    const result = await resolveSlack({ eventType: 'message', customBotCredential: 'cred_bot_1' })

    expect(result?.success).toBe(false)
    if (result?.success) throw new Error('expected failure')
    expect(result?.error?.status).toBe(400)
    expect(result?.error?.message).toContain('not available in this workspace')
  })

  it('rejects an OAuth credential not resolvable in the workflow workspace', async () => {
    mockGetSlackBotCredential.mockResolvedValue(null)
    mockResolveOAuthAccountId.mockResolvedValue({ accountId: 'acct-1' })
    // No credential row queued → resolveTriggerCredentialId returns null.

    const result = await resolveSlack({ eventType: 'message', customBotCredential: 'cred_foreign' })

    expect(result?.success).toBe(false)
    if (result?.success) throw new Error('expected failure')
    expect(result?.error?.status).toBe(400)
    expect(result?.error?.message).toContain('not available in this workspace')
    expect(mockRefreshAccessTokenIfNeeded).not.toHaveBeenCalled()
  })

  it('rejects a non-simSubscribed event on the native Sim app (OAuth account)', async () => {
    mockGetSlackBotCredential.mockResolvedValue(null)
    mockResolveOAuthAccountId.mockResolvedValue({ accountId: 'acct-1' })
    queueTableRows(credential, [{ id: 'cred_oauth_1' }])

    const result = await resolveSlack({
      eventType: 'file_shared',
      customBotCredential: 'cred_oauth_1',
    })

    expect(result?.success).toBe(false)
    if (result?.success) throw new Error('expected failure')
    expect(result?.error?.status).toBe(400)
    expect(result?.error?.message).toContain('not available on the Sim Slack app')
    expect(mockRefreshAccessTokenIfNeeded).not.toHaveBeenCalled()
  })
})

describe('resolveWebhookConfigForBlock — migrated slack_webhook routing', () => {
  const legacySlackTriggerDef = {
    provider: 'slack',
    name: 'Slack Webhook',
    subBlocks: [
      { id: 'signingSecret', mode: 'trigger', required: true },
      { id: 'botToken', mode: 'trigger' },
      { id: 'botCredential', mode: 'trigger' },
    ],
  }

  function resolveLegacySlack(values: Record<string, unknown>) {
    ;(getBlock as unknown as Mock).mockReturnValue({ category: 'triggers' })
    ;(getTrigger as unknown as Mock).mockReturnValue(legacySlackTriggerDef)
    return resolveWebhookConfigForBlock({
      block: makeBlock('slack_webhook', values),
      blocks: {},
      workflow: { workspaceId: 'ws-1' },
      userId: 'deployer-1',
      requestId: 'req-1',
    })
  }

  it('keeps the legacy path while routing the webhook by its migrated bot credential', async () => {
    mockGetSlackBotCredential.mockResolvedValue({
      workspaceId: 'ws-1',
      botToken: 'xoxb-token',
      signingSecret: 'secret',
    })

    const result = await resolveLegacySlack({
      signingSecret: 'legacy-secret',
      botToken: 'legacy-token',
      botCredential: 'cred_bot_1',
      triggerPath: 'legacy-path',
    })

    expect(result?.success).toBe(true)
    if (!result?.success) throw new Error('expected success')
    expect(result.config.provider).toBe('slack')
    expect(result.config.triggerPath).toBe('legacy-path')
    expect(result.config.routingKey).toBe('cred_bot_1')
    expect(result.config.providerConfig).toMatchObject({
      botCredential: 'cred_bot_1',
      credentialId: 'cred_bot_1',
      ingressMode: 'legacy_custom_bot',
    })
  })
})

describe('resolveWebhookConfigForBlock — TikTok routing', () => {
  const tiktokTriggerDef = {
    provider: 'tiktok',
    name: 'TikTok',
    subBlocks: tiktokTrigger.subBlocks,
  }

  function resolveTikTok(
    credentialReference = 'credential-1',
    workflow: Record<string, unknown> = { workspaceId: 'ws-1' }
  ) {
    ;(getBlock as unknown as Mock).mockReturnValue({ category: 'triggers' })
    ;(getTrigger as unknown as Mock).mockReturnValue(tiktokTriggerDef)
    return resolveWebhookConfigForBlock({
      block: makeBlock('tiktok', { triggerCredentials: credentialReference }),
      blocks: {},
      workflow,
      userId: 'deployer-1',
      requestId: 'req-1',
    })
  }

  it('rejects a TikTok credential not available in the workflow workspace', async () => {
    const result = await resolveTikTok('foreign-credential')

    expect(result?.success).toBe(false)
    if (result?.success) throw new Error('expected failure')
    expect(result?.error.message).toContain('not available in this workspace')
    expect(mockResolveOAuthAccountId).not.toHaveBeenCalled()
  })

  it('rejects a malformed TikTok account identity', async () => {
    queueTableRows(credential, [{ id: 'credential-1' }])
    mockResolveOAuthAccountId.mockResolvedValue({ accountId: 'account-1' })
    queueTableRows(account, [{ accountId: 'missing-generated-uuid' }])

    const result = await resolveTikTok()

    expect(result?.success).toBe(false)
    if (result?.success) throw new Error('expected failure')
    expect(result?.error.message).toContain('Reconnect')
  })
})

describe('resolveWebhookConfigForBlock — QuickBooks routing', () => {
  const quickBooksTriggerDef = {
    provider: 'quickbooks',
    name: 'QuickBooks Invoice Events',
    subBlocks: [
      {
        id: 'triggerCredentials',
        mode: 'trigger',
        serviceId: 'quickbooks',
        required: true,
      },
    ],
  }

  function resolveQuickBooks(
    credentialReference: string,
    workflow: Record<string, unknown> = { workspaceId: 'ws-1' }
  ) {
    ;(getBlock as unknown as Mock).mockReturnValue({ category: 'tools' })
    ;(getTrigger as unknown as Mock).mockReturnValue(quickBooksTriggerDef)
    const block = makeBlock('quickbooks', {
      selectedTriggerId: 'quickbooks_invoice_events',
      triggerCredentials: credentialReference,
    })
    block.triggerMode = true
    return resolveWebhookConfigForBlock({
      block,
      blocks: {},
      workflow,
      userId: 'deployer-1',
      requestId: 'req-1',
    })
  }

  it('rejects a QuickBooks credential outside the workflow workspace', async () => {
    const result = await resolveQuickBooks('cred-foreign')

    expect(result?.success).toBe(false)
    if (result?.success) throw new Error('expected failure')
    expect(result?.error?.message).toContain('not available in this workspace')
    expect(mockGetQuickBooksWebhookCredential).not.toHaveBeenCalled()
  })
})

describe('cleanupInactiveDeploymentWebhooks', () => {
  const workflow = { id: 'workflow-1', userId: 'user-1', workspaceId: 'workspace-1' }
  const input = {
    workflowId: 'workflow-1',
    workflow,
    requestId: 'request-1',
    protectedDeploymentVersionId: null,
    limit: 5,
  }

  function staleWebhookRow(id: string) {
    return {
      id,
      workflowId: 'workflow-1',
      deploymentVersionId: 'version-1',
      provider: 'github',
      providerConfig: {},
      archivedAt: null,
      createdAt: new Date('2026-07-14T08:00:00.000Z'),
    }
  }

  beforeEach(() => {
    mockIsDeploymentVersionActive.mockResolvedValue(false)
    mockIsDeploymentVersionProtected.mockResolvedValue(false)
  })

  it('retires one bounded batch of stale rows and reports the remainder', async () => {
    queueTableRows(webhook, [
      staleWebhookRow('wh-1'),
      staleWebhookRow('wh-2'),
      staleWebhookRow('wh-3'),
    ])
    queueTableRows(workflowDeploymentVersion, [{ id: 'version-1' }])
    queueTableRows(workflowDeploymentVersion, [{ id: 'version-1' }])

    await expect(cleanupInactiveDeploymentWebhooks({ ...input, limit: 2 })).resolves.toEqual({
      hasMore: true,
    })

    expect(vi.mocked(cleanupExternalWebhook)).toHaveBeenCalledTimes(2)
    expect(vi.mocked(cleanupExternalWebhook)).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'wh-1' }),
      workflow,
      'request-1',
      { throwOnError: true }
    )
    expect(dbChainMockFns.delete).toHaveBeenCalledTimes(2)
  })

  it('excludes the version the current operation is preparing from the batch', async () => {
    queueTableRows(webhook, [])

    await expect(
      cleanupInactiveDeploymentWebhooks({ ...input, protectedDeploymentVersionId: 'version-3' })
    ).resolves.toEqual({ hasMore: false })

    expect(ne).toHaveBeenCalledWith(webhook.deploymentVersionId, 'version-3')
  })

  it('stops before any provider call once the fence reports a change', async () => {
    queueTableRows(webhook, [staleWebhookRow('wh-1')])

    await expect(
      cleanupInactiveDeploymentWebhooks({ ...input, shouldContinue: async () => false })
    ).resolves.toEqual({ hasMore: true })

    expect(vi.mocked(cleanupExternalWebhook)).not.toHaveBeenCalled()
    expect(dbChainMockFns.delete).not.toHaveBeenCalled()
  })

  it('leaves a row alone when its version was re-activated after the batch was selected', async () => {
    queueTableRows(webhook, [staleWebhookRow('wh-1')])
    mockIsDeploymentVersionActive.mockResolvedValue(true)

    await expect(cleanupInactiveDeploymentWebhooks(input)).resolves.toEqual({ hasMore: true })

    expect(mockIsDeploymentVersionActive).toHaveBeenCalledWith('workflow-1', 'version-1')
    expect(vi.mocked(cleanupExternalWebhook)).not.toHaveBeenCalled()
    expect(dbChainMockFns.delete).not.toHaveBeenCalled()
  })
})

describe('saveTriggerWebhooksForDeploy activation recovery', () => {
  beforeEach(() => {
    resetDbChainMock()
  })
  it.each([false, true])(
    'recovers activation failure when cleanup fails: %s',
    async (cleanupFails) => {
      const persisted = new Map<string, Record<string, unknown>>()
      const external = new Map<string, { active: boolean }>()
      let activationMustFail = true
      let nextExternalId = 0
      vi.mocked(getBlock).mockReturnValue({ category: 'triggers' })
      triggersMockFns.mockIsTriggerValid.mockReturnValue(true)
      triggersMockFns.mockGetTrigger.mockReturnValue({
        provider: 'plane',
        name: 'Plane',
        subBlocks: [],
      })
      vi.mocked(getProviderHandler).mockReturnValue({
        createSubscription: async () => undefined,
        activateSubscription: async () => undefined,
      })
      vi.mocked(hasWebhookConfigChanged).mockReturnValue(false)
      vi.mocked(findConflictingWebhookPathOwner).mockResolvedValue(null)
      dbChainMockFns.values.mockImplementation((...args: unknown[]) => {
        const row = toRecord(args[0])
        if (typeof row.id !== 'string' || persisted.has(row.id))
          throw new Error('duplicate or invalid webhook ID')
        persisted.set(row.id, structuredClone(row))
        return {
          returning: dbChainMockFns.returning,
          onConflictDoUpdate: dbChainMockFns.onConflictDoUpdate,
          onConflictDoNothing: dbChainMockFns.onConflictDoNothing,
        }
      })
      dbChainMockFns.set.mockImplementation((values: unknown) => {
        const row = [...persisted.values()][0]
        if (row && typeof row.id === 'string')
          persisted.set(row.id, { ...row, ...structuredClone(toRecord(values)) })
        return { where: async () => [] }
      })
      dbChainMockFns.delete.mockImplementation(() => ({
        where: async () => {
          persisted.clear()
          return []
        },
      }))
      vi.mocked(createExternalWebhookSubscription).mockImplementation(async (_request, row) => {
        const externalId = `external-${++nextExternalId}`
        external.set(externalId, { active: false })
        return {
          updatedProviderConfig: {
            ...toRecord(row.providerConfig),
            externalId,
            webhookSecret: 'test-secret',
            subscriptionActivationPending: true,
          },
          externalSubscriptionCreated: true,
        }
      })
      vi.mocked(activateExternalWebhookSubscription).mockImplementation(async (_request, row) => {
        const externalId = String(toRecord(row.providerConfig).externalId)
        const resource = external.get(externalId)
        if (!resource) throw new Error('provider subscription missing')
        if (activationMustFail) {
          activationMustFail = false
          throw new Error('activation unavailable')
        }
        resource.active = true
      })
      vi.mocked(cleanupExternalWebhook).mockImplementation(
        async (row, _workflow, _requestId, options) => {
          if (cleanupFails) {
            if (options?.throwOnError) throw new Error('cleanup unavailable')
            return
          }
          external.delete(String(toRecord(row.providerConfig).externalId))
        }
      )
      const block = makeBlock('plane_workitem_created', {})
      const input = {
        request: createMockRequest('POST'),
        workflowId: 'workflow-1',
        workflow: { id: 'workflow-1', workspaceId: 'workspace-1' },
        userId: 'user-1',
        blocks: { [block.id]: block },
        requestId: 'request-1',
        deploymentVersionId: 'version-1',
      }
      queueTableRows(webhook, [])
      expect((await saveTriggerWebhooksForDeploy(input)).success).toBe(false)
      expect(persisted.size).toBe(cleanupFails ? 1 : 0)
      expect(external.size).toBe(cleanupFails ? 1 : 0)
      const retainedExternalId = cleanupFails
        ? String(toRecord([...persisted.values()][0].providerConfig).externalId)
        : undefined
      queueTableRows(webhook, [...persisted.values()])
      expect((await saveTriggerWebhooksForDeploy(input)).success).toBe(true)
      expect(persisted.size).toBe(1)
      expect(external.size).toBe(1)
      const config = toRecord([...persisted.values()][0].providerConfig)
      expect(config.webhookSecret).toBe('test-secret')
      expect(external.get(String(config.externalId))?.active).toBe(true)
      if (cleanupFails) expect(config.externalId).toBe(retainedExternalId)
      vi.mocked(activateExternalWebhookSubscription).mockRejectedValue(
        new Error('provider unavailable')
      )
      queueTableRows(webhook, [...persisted.values()])
      expect((await saveTriggerWebhooksForDeploy(input)).success).toBe(true)
    }
  )
})

describe('prepareStableTriggerWebhooksForDeploy failure status', () => {
  const prepare = (failure: unknown) => {
    vi.mocked(prepareStableWebhookRegistrations).mockRejectedValueOnce(failure)
    return prepareStableTriggerWebhooksForDeploy({
      request: createMockRequest('POST'),
      workflowId: 'workflow-1',
      workflow: { id: 'workflow-1', workspaceId: 'workspace-1' },
      userId: 'user-1',
      blocks: {},
      requestId: 'request-1',
      deploymentVersionId: 'version-1',
      operationId: 'operation-1',
      generation: 1,
    })
  }
  const rejected = new WebhookDeploymentConfigurationError('Zoho Desk webhook creation failed')

  it('fails terminally when every candidate was rejected for its configuration', async () => {
    const result = await prepare(new AggregateError([rejected, rejected]))
    expect(result.error?.status).toBe(400)
  })

  it('stays retryable when any candidate failed transiently', async () => {
    const result = await prepare(new AggregateError([rejected, new Error('HTTP 503')]))
    expect(result.error?.status).toBe(500)
  })

  it('reports an egress outage as unavailable', async () => {
    const outage = new OutboundRoutingError('GATEWAY_UNAVAILABLE')
    const result = await prepare(new AggregateError([rejected, outage]))
    expect(result.error).toEqual({ message: EGRESS_UNAVAILABLE_MESSAGE, status: 503 })
  })
})
