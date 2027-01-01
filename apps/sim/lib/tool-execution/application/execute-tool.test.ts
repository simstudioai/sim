import type { PersonalApiKeyPrincipal, SessionPrincipal } from '@sim/auth/principal'
import {
  createPersonalApiKeyPrincipal,
  createSessionPrincipal,
  createWorkspaceApiKeyPrincipal,
} from '@sim/testing/factories/principal.factory'
import { auditMock, auditMockFns } from '@sim/testing/mocks/audit.mock'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import { billingThresholdMock } from '@sim/testing/mocks/billing-threshold.mock'
import {
  billingUsageGateCacheMock,
  billingUsageGateCacheMockFns,
} from '@sim/testing/mocks/billing-usage-gate-cache.mock'
import {
  billingUsageLogMock,
  billingUsageLogMockFns,
} from '@sim/testing/mocks/billing-usage-log.mock'
import {
  blockVisibilityMock,
  blockVisibilityMockFns,
} from '@sim/testing/mocks/block-visibility.mock'
import {
  credentialsAccessMock,
  credentialsAccessMockFns,
} from '@sim/testing/mocks/credentials-access.mock'
import {
  customBlockOperationsMock,
  customBlockOperationsMockFns,
} from '@sim/testing/mocks/custom-block-operations.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { environmentUtilsMockFns } from '@sim/testing/mocks/environment-utils.mock'
import {
  integrationsAvailabilityMock,
  integrationsAvailabilityMockFns,
} from '@sim/testing/mocks/integrations-availability.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import {
  workspaceContextMock,
  workspaceContextMockFns,
} from '@sim/testing/mocks/workspace-context.mock'
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest'

const hoisted = vi.hoisted(() => ({
  allowedIntegrationTypes: vi.fn(),
  executeFileManage: vi.fn(),
}))

vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)

vi.mock('@sim/audit', () => auditMock)

vi.mock('@/lib/credentials/access', () => credentialsAccessMock)

vi.mock('@/lib/integrations/principal-scope.server', () => ({
  allowedIntegrationTypes: hoisted.allowedIntegrationTypes,
  principalUserId: (principal: { kind: string; userId?: string; subjectUserId?: string }) =>
    principal.kind === 'session' || principal.kind === 'personal_api_key'
      ? principal.userId
      : principal.kind === 'delegated'
        ? principal.subjectUserId
        : undefined,
}))

vi.mock('@/lib/core/config/block-visibility', () => blockVisibilityMock)

vi.mock('@/lib/workflows/custom-blocks/operations', () => customBlockOperationsMock)

vi.mock('@/lib/integrations/availability.server', () => integrationsAvailabilityMock)

vi.mock('@/blocks/custom/server-overlay', () => ({
  withCustomBlockOverlay: <T>(_rows: unknown, run: () => Promise<T>) => run(),
}))

vi.mock('@/blocks/visibility/server-context', () => ({
  withBlockVisibility: <T>(_state: unknown, run: () => Promise<T>) => run(),
}))

vi.mock('@/tools/utils', () => ({
  getTool: (toolId: string) =>
    Object.hasOwn(TOOL_METADATA, toolId) ? TOOL_METADATA[toolId] : undefined,
}))

vi.mock('@/tools/tool-ids', () => ({
  getToolIds: () => Object.freeze(Object.keys(TOOL_METADATA)),
  resolveToolId: (toolId: string) => toolId,
}))

vi.mock('@/tools', () => toolsMock)

vi.mock('@/lib/internal/file/operations', () => ({
  executeFileManageOperation: hoisted.executeFileManage,
  getFileContentProvenance: vi.fn(),
  fileContentJsonResponse: vi.fn(),
}))

vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)

vi.mock('@/lib/billing/core/usage-gate-cache', () => billingUsageGateCacheMock)

vi.mock('@/lib/billing/core/usage-log', () => billingUsageLogMock)

vi.mock('@/lib/billing/threshold-billing', () => billingThresholdMock)

import { NOT_A_CONNECTION_MEMBER } from '@/lib/auth/credential-access'
import { observeContentDelivery } from '@/lib/core/application'
import { markCopilotWorkspaceInvocation } from '@/lib/core/application/copilot-workspace-invocation'
import { executeFileTool } from '@/lib/internal/file/execute-tool'
import type { InternalToolOperationContext } from '@/lib/internal/tool-operations/types'
import { createCopilotChatPrincipal } from '@/lib/mothership/auth/application-delegation'
import { TOOL_EXECUTION_DELEGATION_AUDIENCE } from '@/lib/tool-execution/application/authorization'
import {
  executeToolForCaller,
  ToolUsageLimitExceededError,
} from '@/lib/tool-execution/application/execute-tool'
import { getAllBlocks, getBlock, getBlockMeta } from '@/blocks/registry'
import type { BlockConfig } from '@/blocks/types'
import { enrichmentRunTool } from '@/tools/enrichment/run'
import { fileReadTool } from '@/tools/file/get'
import { functionExecuteTool } from '@/tools/function/execute'
import { llmChatTool } from '@/tools/llm/chat'
import { searchTool } from '@/tools/search/tool'

const TOOL_METADATA: Record<string, Record<string, unknown>> = {
  file_read: { ...fileReadTool },
  llm_chat: { ...llmChatTool },
  function_execute: { ...functionExecuteTool },
  search_tool: { ...searchTool },
  enrichment_run: { ...enrichmentRunTool },
  slack_message: {
    id: 'slack_message',
    name: 'Slack Send Message',
    effect: 'write',
    params: {
      accessToken: { type: 'string', required: true, visibility: 'hidden' },
      text: { type: 'string', required: true, visibility: 'user-or-llm' },
    },
    oauth: { required: true, provider: 'slack' },
  },
  firecrawl_scrape: {
    id: 'firecrawl_scrape',
    name: 'Firecrawl Scrape',
    effect: 'read',
    params: {
      url: { type: 'string', required: true, visibility: 'user-or-llm' },
      apiKey: { type: 'string', required: true, visibility: 'user-only' },
    },
    hosting: { apiKeyParam: 'apiKey' },
  },
  image_generate: {
    id: 'image_generate',
    name: 'Image Generate',
    params: {
      provider: { type: 'string', required: true, visibility: 'user-only' },
      apiKey: { type: 'string', required: true, visibility: 'user-only' },
    },
    hosting: {
      apiKeyParam: 'apiKey',
      enabled: (params: { provider?: unknown }) => params.provider === 'falai',
    },
  },
  snowflake_execute_sql: {
    id: 'snowflake_execute_sql',
    name: 'Snowflake Execute SQL',
    params: {
      oauthCredential: { type: 'string', required: true, visibility: 'user-only' },
      statement: { type: 'string', required: true, visibility: 'user-or-llm' },
    },
  },
  thinking_tool: {
    id: 'thinking_tool',
    name: 'Thinking',
    params: { thought: { type: 'string', required: true, visibility: 'llm-only' } },
  },
  zendesk_get_ticket: {
    id: 'zendesk_get_ticket',
    name: 'Zendesk Get Ticket',
    params: {
      subdomain: { type: 'string', required: true, visibility: 'user-only' },
      apiToken: { type: 'string', required: true, visibility: 'user-only' },
      ticketId: { type: 'string', required: true, visibility: 'user-or-llm' },
    },
  },
  saved_key_call: {
    id: 'saved_key_call',
    name: 'Saved Key Call',
    oauth: {
      required: false,
      provider: 'aws',
      credentialKind: 'service-account',
      credentialSuppliedParams: ['accessKeyId', 'secretAccessKey'],
    },
    params: {
      accessKeyId: { type: 'string', required: true, visibility: 'user-only' },
      secretAccessKey: { type: 'string', required: true, visibility: 'user-only' },
      bucket: { type: 'string', required: true, visibility: 'user-or-llm' },
    },
  },
  preview_call: { id: 'preview_call', name: 'Preview Call', params: {} },
  confluence_read_v2: { id: 'confluence_read_v2', name: 'Confluence Read', params: {} },
}

const WORKSPACE_ID = 'workspace-1'

const mocks = {
  ...hoisted,
  getBlockVisibility: blockVisibilityMockFns.mockGetBlockVisibility,
  listCustomBlocks: customBlockOperationsMockFns.mockListCustomBlocksWithInputsForWorkspace,
  isDeploymentAvailable:
    integrationsAvailabilityMockFns.mockIsIntegrationDeploymentAvailableForVisibility,
  recordUsage: billingUsageLogMockFns.mockRecordUsage,
  loadWorkspace: workspaceContextMockFns.mockLoadActiveWorkspaceApplicationContext,
  resolvePermission: workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission,
  getAllBlocks: vi.mocked(getAllBlocks),
  executeRegistryTool: toolsMockFns.mockExecuteTool,
  resolveBillingAttribution: billingAttributionMockFns.mockResolveBillingAttribution,
  checkUsageLimits: billingUsageGateCacheMockFns.mockCheckExecutionUsageLimits,
}

vi.mocked(getBlock).mockReturnValue(undefined as never)
vi.mocked(getBlockMeta).mockReturnValue({ tags: [] } as never)
billingAttributionMockFns.mockToBillingContext.mockImplementation(() => ({
  billingEntity: { type: 'workspace', id: WORKSPACE_ID },
  billingPeriod: { start: new Date('2026-01-01'), end: new Date('2026-02-01') },
}))

const workspaceContext = {
  workspaceId: WORKSPACE_ID,
  workspaceOrganizationId: 'org-1',
  allowPersonalApiKeys: true,
  billedAccountUserId: 'billing-owner-1',
}

const principal = createPersonalApiKeyPrincipal()
const workspaceKey = createWorkspaceApiKeyPrincipal({ workspaceId: WORKSPACE_ID })

function block(overrides: Partial<BlockConfig> & { type: string }): BlockConfig {
  return {
    name: overrides.type,
    description: `${overrides.type} block`,
    category: 'tools',
    bgColor: '#000000',
    icon: (() => null) as unknown as BlockConfig['icon'],
    subBlocks: [],
    tools: { access: [] },
    inputs: {},
    outputs: {},
    ...overrides,
  } as BlockConfig
}

const fileBlock = block({ type: 'file_v5', tools: { access: ['file_read'] } })
const slackBlock = block({ type: 'slack', tools: { access: ['slack_message'] } })
const firecrawlBlock = block({ type: 'firecrawl', tools: { access: ['firecrawl_scrape'] } })
const imageBlock = block({ type: 'image_generator', tools: { access: ['image_generate'] } })
const previewBlock = block({
  type: 'preview_thing',
  preview: true,
  tools: { access: ['preview_call'] },
})
const zendeskBlock = block({ type: 'zendesk', tools: { access: ['zendesk_get_ticket'] } })
const thinkingBlock = block({ type: 'thinking', tools: { access: ['thinking_tool'] } })
const savedKeyBlock = block({ type: 'saved_key', tools: { access: ['saved_key_call'] } })
const snowflakeBlock = block({ type: 'snowflake', tools: { access: ['snowflake_execute_sql'] } })
const simPaidBlock = block({
  type: 'sim_paid',
  tools: {
    access: ['llm_chat', 'function_execute', 'search_tool', 'enrichment_run'],
  },
})
const confluenceBlock = block({
  type: 'confluence_v2',
  tools: { access: ['confluence_read_v2'] },
})

function run(input: Partial<Parameters<typeof executeToolForCaller.execute>[0]['input']> = {}) {
  return executeToolForCaller.execute({
    principal,
    input: {
      workspaceId: WORKSPACE_ID,
      toolId: 'firecrawl_scrape',
      input: { url: 'https://example.com' },
      ...input,
    },
  })
}

function usableCredentialIn(workspaceId: string) {
  return {
    credential: { id: 'credential-1', workspaceId, type: 'service_account' },
    member: { role: 'member' },
    hasWorkspaceAccess: true,
    isAdmin: false,
  }
}

describe('executeToolForCaller', () => {
  afterAll(resetEnvFlagsMock)

  beforeEach(() => {
    // Hosted-key injection only happens where Sim hosts keys.
    setEnvFlags({ isHosted: true })
    mocks.loadWorkspace.mockResolvedValue(workspaceContext)
    mocks.resolvePermission.mockResolvedValue('write')
    mocks.allowedIntegrationTypes.mockResolvedValue(null)
    mocks.getBlockVisibility.mockResolvedValue({ revealed: new Set(), disabled: new Set() })
    mocks.listCustomBlocks.mockResolvedValue([])
    mocks.isDeploymentAvailable.mockReturnValue(true)
    mocks.getAllBlocks.mockReturnValue([
      fileBlock,
      slackBlock,
      firecrawlBlock,
      imageBlock,
      previewBlock,
      confluenceBlock,
      zendeskBlock,
      thinkingBlock,
      snowflakeBlock,
      savedKeyBlock,
      simPaidBlock,
    ])
    mocks.executeRegistryTool.mockResolvedValue({ success: true, output: { markdown: '# Hi' } })
    mocks.resolveBillingAttribution.mockResolvedValue({ workspaceId: WORKSPACE_ID })
    mocks.checkUsageLimits.mockResolvedValue({ isExceeded: false })
    environmentUtilsMockFns.mockGetEffectiveDecryptedEnv.mockResolvedValue({})
    credentialsAccessMockFns.mockGetCredentialActorContext.mockResolvedValue(
      usableCredentialIn(WORKSPACE_ID)
    )
  })

  it.each<PersonalApiKeyPrincipal | SessionPrincipal>([principal, createSessionPrincipal()])(
    'hands the authenticated $kind caller through to the real File handler',
    async (caller) => {
      mocks.executeFileManage.mockResolvedValue(
        Response.json({ success: true, data: { files: [{ id: 'file-1' }] } })
      )
      /** Adapt the existing registry mock at its dispatch boundary; admission and File handling are real. */
      mocks.executeRegistryTool.mockImplementationOnce(
        async (
          toolId: string,
          params: Parameters<typeof fileReadTool.operation.input>[0],
          options: { operationContext: InternalToolOperationContext }
        ) => {
          const response = await executeFileTool({
            toolId,
            input: fileReadTool.operation.input(params),
            context: options.operationContext,
            headers: new Headers(),
            requestId: 'direct-file-read',
          })
          return fileReadTool.transformResponse?.(response)
        }
      )

      const result = await executeToolForCaller.execute({
        principal: caller,
        input: { workspaceId: WORKSPACE_ID, toolId: 'file_read', input: { fileId: 'file-1' } },
      })

      expect(result).toMatchObject({ status: 'succeeded', output: { files: [{ id: 'file-1' }] } })
      const [, params, options] = mocks.executeRegistryTool.mock.calls[0]
      expect(options.operationContext.callerPrincipal).toBe(caller)
      expect(options.operationContext).toMatchObject({
        governedUserId: caller.userId,
        governedSubjectHoldsGrants: true,
      })
      expect(options.operationContext.workflowId).toBe('')
      expect(options.operationContext.executorDelegationOrigin).toBeUndefined()
      expect(params).not.toHaveProperty('callerPrincipal')
      expect(params._context).not.toHaveProperty('callerPrincipal')
      expect(mocks.executeFileManage.mock.calls[0]?.[1].principal).toBe(caller)
    }
  )

  it.each(['callerPrincipal', 'principal', 'operationContext', '_context'])(
    'rejects caller input attempting to supply %s authority',
    async (key) => {
      await expect(
        run({ input: { url: 'https://a.co', [key]: { callerPrincipal: principal } } })
      ).rejects.toMatchObject({ code: 'validation' })
      expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
    }
  )

  it('acts as the authenticated caller and enforces credential access', async () => {
    await run({ input: { url: 'https://example.com' } })

    const [, params] = mocks.executeRegistryTool.mock.calls[0]
    expect(params._context).toMatchObject({
      userId: 'user-1',
      workspaceId: WORKSPACE_ID,
      enforceCredentialAccess: true,
    })
  })

  it.each([
    [
      'no secret actor resolves no reference',
      {
        secretActorUserId: null,
        userIsActing: false,
        secretMountPolicy: { secretScope: 'all' as const, mountedSecrets: [] },
      },
      'off',
      false,
    ],
    [
      'a selected mount policy bounds every reference',
      {
        secretActorUserId: 'user-1',
        userIsActing: true,
        secretMountPolicy: { secretScope: 'selected' as const, mountedSecrets: ['MOUNTED'] },
      },
      'explicit',
      true,
    ],
  ])(
    "holds a Copilot run's call to its secret authority: %s",
    async (_case, authority, mode, readsEnv) => {
      environmentUtilsMockFns.mockGetEffectiveDecryptedEnv.mockResolvedValue({
        FIRECRAWL_KEY: 'fc-own',
        MOUNTED: 'mounted',
      })
      const copilot = createCopilotChatPrincipal(
        { userIsActing: true, userId: 'user-1', workspaceId: WORKSPACE_ID, chatId: 'chat-1' },
        TOOL_EXECUTION_DELEGATION_AUDIENCE
      )
      markCopilotWorkspaceInvocation(copilot, authority)

      await observeContentDelivery({ admit: async (sources) => sources.map(() => true) }, () =>
        executeToolForCaller.execute({
          principal: copilot,
          input: {
            workspaceId: WORKSPACE_ID,
            toolId: 'firecrawl_scrape',
            input: { url: 'https://example.com', apiKey: '{{FIRECRAWL_KEY}}' },
          },
        })
      )

      const [, params] = mocks.executeRegistryTool.mock.calls[0]
      expect(params.apiKey).toBe('{{FIRECRAWL_KEY}}')
      expect(params._context).toMatchObject({
        envReferenceMode: mode,
        secretMountPolicy: authority.secretMountPolicy,
      })
      expect(environmentUtilsMockFns.mockGetEffectiveDecryptedEnv).toHaveBeenCalledTimes(
        readsEnv ? 1 : 0
      )
    }
  )

  it('conceals a tool no visible block exposes as absent', async () => {
    await expect(run({ toolId: 'preview_call' })).rejects.toMatchObject({
      code: 'not_found',
      message: 'Tool not found',
    })
    expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
  })

  /**
   * A denied integration is a decision an admin made and can reverse, and the
   * built-in catalog is public — so it is named rather than concealed, unlike
   * the unrevealed preview above.
   */
  it('refuses an integration the workspace does not permit, naming the cause', async () => {
    mocks.allowedIntegrationTypes.mockResolvedValue(new Set(['slack']))

    await expect(run({ toolId: 'firecrawl_scrape' })).rejects.toMatchObject({
      code: 'forbidden',
      detailCode: 'INTEGRATION_NOT_ALLOWED',
    })
    expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
  })

  /**
   * The workflow path validates `user-only` parameters during serialization.
   * This path has no serialization step, so without an explicit check a missing
   * credential reached the provider as `undefined`.
   */
  it('refuses a missing required user-only input, naming every one of them', async () => {
    await expect(
      run({ toolId: 'zendesk_get_ticket', input: { ticketId: '42' } })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('input.subdomain'),
    })
    expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
  })

  /**
   * `firecrawl_scrape` declares `apiKey` required and `user-only`, and Sim
   * supplies it. Rejecting the omission would make every hosted-key tool
   * uncallable without a key the caller does not need to have.
   */
  it('does not require a key the deployment hosts', async () => {
    await expect(run({ input: { url: 'https://example.com' } })).resolves.toMatchObject({
      status: 'succeeded',
    })
  })

  it('does not require the key when a reference selects the provider the deployment hosts', async () => {
    environmentUtilsMockFns.mockGetEffectiveDecryptedEnv.mockResolvedValue({
      IMAGE_PROVIDER: 'falai',
    })

    await expect(
      run({ toolId: 'image_generate', input: { provider: '{{IMAGE_PROVIDER}}' } })
    ).resolves.toMatchObject({ status: 'succeeded' })
  })

  /**
   * AWS tools take inline keys or a saved credential. With a `credentialId` the
   * executor resolves the keys server-side, so the caller must not be asked
   * for them; without one, they are still required.
   */
  it('does not require inline keys a saved credential supplies', async () => {
    const input = { bucket: 'reports' }

    await expect(
      run({ toolId: 'saved_key_call', credentialId: 'aws-credential', input })
    ).resolves.toMatchObject({ status: 'succeeded' })
    await expect(run({ toolId: 'saved_key_call', input })).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('input.accessKeyId'),
    })
  })

  describe('audit trail', () => {
    const sendSlack = () =>
      run({ toolId: 'slack_message', credentialId: 'credential-1', input: { text: 'secret plan' } })

    it('records a tool that changes something outside Sim, without copying its input', async () => {
      await sendSlack()

      expect(auditMockFns.mockRecordAudit).toHaveBeenCalledTimes(1)
      const entry = auditMockFns.mockRecordAudit.mock.calls[0][0]
      expect(entry).toMatchObject({
        workspaceId: WORKSPACE_ID,
        actorId: 'user-1',
        action: 'tool.executed',
        resourceType: 'tool',
        resourceId: 'slack_message',
        resourceName: 'Slack Send Message',
        metadata: {
          toolId: 'slack_message',
          status: 'succeeded',
          effect: 'write',
          credentialId: 'credential-1',
        },
      })
      expect(JSON.stringify(entry)).not.toContain('secret plan')
    })

    it.each([
      ['the provider rejected', 'channel_not_found'],
      ['Sim refused inside the run', 'Tool slack_message is not allowed by your permission group'],
      ['a parser echoed the input back', 'Invalid JSON near "secret plan"'],
    ])('records a write %s as failed, without its error text', async (_case, error) => {
      mocks.executeRegistryTool.mockResolvedValue({ success: false, error })

      await sendSlack()

      const entry = auditMockFns.mockRecordAudit.mock.calls[0][0]
      expect(entry).toMatchObject({
        description: 'Ran Slack Send Message (failed)',
        metadata: { status: 'failed' },
      })
      expect(JSON.stringify(entry)).not.toContain(error)
    })

    it('records a read as a read, without copying its input', async () => {
      await run({ input: { url: 'https://example.com/private-report' } })

      expect(auditMockFns.mockRecordAudit).toHaveBeenCalledTimes(1)
      const entry = auditMockFns.mockRecordAudit.mock.calls[0][0]
      expect(entry).toMatchObject({
        action: 'tool.executed',
        resourceId: 'firecrawl_scrape',
        description: 'Ran Firecrawl Scrape',
        metadata: { toolId: 'firecrawl_scrape', status: 'succeeded', effect: 'read' },
      })
      expect(JSON.stringify(entry)).not.toContain('private-report')
    })

    it('records nothing for a call refused before it dispatched', async () => {
      await expect(run({ toolId: 'slack_message', input: { text: 'hi' } })).rejects.toMatchObject({
        code: 'validation',
      })

      expect(auditMockFns.mockRecordAudit).not.toHaveBeenCalled()
    })
  })

  it('refuses a credential from another workspace the caller can use', async () => {
    credentialsAccessMockFns.mockGetCredentialActorContext.mockResolvedValue(
      usableCredentialIn('workspace-a')
    )

    await expect(
      run({ toolId: 'slack_message', credentialId: 'credential-1', input: { text: 'hi' } })
    ).rejects.toMatchObject({
      code: 'forbidden',
      detailCode: 'CREDENTIAL_NOT_USABLE',
      message: expect.stringContaining('credential you can use in this workspace'),
    })
    expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
  })

  /**
   * A workspace admin may manage a teammate's OAuth login but not act through it. Their remedy
   * (join the connection) differs from every other credential refusal, so it carries its own code.
   */
  it('refuses an admin acting through a connection they are not a member of, naming why', async () => {
    credentialsAccessMockFns.mockGetCredentialActorContext.mockResolvedValue({
      credential: { id: 'credential-1', workspaceId: WORKSPACE_ID, type: 'oauth' },
      member: null,
      hasWorkspaceAccess: true,
      isAdmin: true,
    })

    await expect(
      run({ toolId: 'slack_message', credentialId: 'credential-1', input: { text: 'hi' } })
    ).rejects.toMatchObject({
      code: 'forbidden',
      detailCode: 'CONNECTION_MEMBERSHIP_REQUIRED',
      message: NOT_A_CONNECTION_MEMBER,
    })
    expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
  })

  it('requires a credential for an OAuth tool before it dispatches', async () => {
    await expect(run({ toolId: 'slack_message', input: { text: 'hi' } })).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('credentialId is required'),
    })
    expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
  })

  /**
   * The alias check has to run before the declared-key check, or a tool that
   * declares `oauthCredential` lets a caller bypass the top-level field and
   * credential precedence starts differing per tool.
   */
  it('refuses input.oauthCredential even where the tool declares it', async () => {
    await expect(
      run({
        toolId: 'snowflake_execute_sql',
        input: { statement: 'select 1', oauthCredential: 'cred-sf' },
      })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('top-level credentialId'),
    })
    expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
  })

  it('refuses a hosted-key flag smuggled in as an argument', async () => {
    await expect(
      run({ input: { url: 'https://a.co', __usingHostedKey: true } })
    ).rejects.toMatchObject({
      code: 'validation',
    })
  })

  /**
   * The executor reads this straight out of params and forwards it to
   * credential-token resolution as an impersonation request. No tool declares
   * it, which is why the check is a declared-parameter allowlist rather than a
   * list of names someone remembered.
   */
  it('refuses an undeclared impersonation field', async () => {
    await expect(
      run({ input: { url: 'https://a.co', impersonateUserEmail: 'someone@example.com' } })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('impersonateUserEmail'),
    })
    expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
  })

  it('refuses a credential named inline instead of at the top level', async () => {
    await expect(
      run({ input: { url: 'https://a.co', credential: 'cred-1' } })
    ).rejects.toMatchObject({
      code: 'validation',
      message: expect.stringContaining('credentialId'),
    })
  })

  /**
   * The ledger de-duplicates on `eventKey`, and the derived key is a hash of
   * actor, workspace, source and description — identical for every call to the
   * same tool. Without a per-call id, `onConflictDoNothing` billed the first
   * hosted-key call and silently dropped every one after it.
   */
  it('gives each call its own ledger event so repeat calls all bill', async () => {
    mocks.executeRegistryTool.mockResolvedValue({
      success: true,
      output: { cost: { total: 0.004 } },
    })

    await run()
    await run()

    const keys = mocks.recordUsage.mock.calls.map((call) => call[0].entries[0].eventKey)
    expect(keys).toHaveLength(2)
    expect(keys[0]).toBeTruthy()
    expect(keys[0]).not.toBe(keys[1])
  })

  it('refuses a workspace API key: the call runs under a person or not at all', async () => {
    await expect(
      executeToolForCaller.execute({
        principal: workspaceKey,
        input: { workspaceId: WORKSPACE_ID, toolId: 'firecrawl_scrape', input: {} },
      })
    ).rejects.toMatchObject({ code: 'forbidden' })
  })

  it('bills hosted-key spend to the workspace', async () => {
    mocks.executeRegistryTool.mockResolvedValue({
      success: true,
      output: { markdown: '# Hi', cost: { total: 0.004 } },
    })

    await run()

    expect(mocks.recordUsage).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'user-1',
        workspaceId: WORKSPACE_ID,
        entries: [expect.objectContaining({ category: 'tool', source: 'api-tool', cost: 0.004 })],
      })
    )
  })

  /** `output.cost` alone proves nothing: an MCP server can put one in its own result. */
  it('does not bill a cost reported by a tool that does not spend for Sim', async () => {
    mocks.executeRegistryTool.mockResolvedValue({
      success: true,
      output: { chunk: 'ok', cost: { total: 0.002 } },
    })

    await run({
      toolId: 'zendesk_get_ticket',
      input: { ticketId: '4', subdomain: 'a', apiToken: 't' },
    })

    expect(mocks.recordUsage).not.toHaveBeenCalled()
  })

  /**
   * The BYOK shape. The registry injected the org's own key and returned
   * `isUsingHostedKey: false`, so it wrote no `output.cost` — and the caller
   * omitted the key, which a pre-dispatch derivation reads as "Sim's". Only the
   * registry's verdict, carried by the presence of the cost it alone writes,
   * gets this right.
   */
  it('does not bill a BYOK call, where the key was omitted but Sim did not pay', async () => {
    mocks.executeRegistryTool.mockResolvedValue({
      success: true,
      output: { markdown: '# Hi' },
    })

    await run({ input: { url: 'https://a.co' } })

    expect(mocks.recordUsage).not.toHaveBeenCalled()
  })

  it.each<[string, Record<string, unknown>]>([
    ['llm_chat', { model: 'gpt-5.5-pro', context: 'hi' }],
    ['function_execute', { language: 'python', code: 'print(1)' }],
    ['search_tool', { query: 'sim' }],
    ['enrichment_run', { enrichmentId: 'work-email', inputs: {} }],
  ])('refuses %s over the usage limit before it spends anything', async (toolId, input) => {
    mocks.checkUsageLimits.mockResolvedValue({ isExceeded: true })

    await expect(run({ toolId, input })).rejects.toBeInstanceOf(ToolUsageLimitExceededError)
    expect(mocks.executeRegistryTool).not.toHaveBeenCalled()
  })

  it('bills the sandbox a Function used even though its code failed', async () => {
    mocks.executeRegistryTool.mockResolvedValue({
      success: false,
      error: 'ValueError',
      output: { cost: { input: 0, output: 0, total: 0.014 } },
    })

    await expect(
      run({ toolId: 'function_execute', input: { code: 'raise ValueError()' } })
    ).resolves.toMatchObject({ status: 'failed' })
    expect(mocks.recordUsage.mock.calls.map(([usage]) => usage.entries[0].cost)).toEqual([0.014])
  })

  const referencedImageCall = {
    toolId: 'image_generate',
    input: { provider: '{{IMAGE_PROVIDER}}', apiKey: '{{IMAGE_KEY}}' },
  }

  it.each<[string, Parameters<typeof run>[0], Record<string, string>]>([
    ['the key is omitted', { input: { url: 'https://a.co' } }, {}],
    [
      'the key references an empty variable',
      { input: { url: 'https://a.co', apiKey: '{{FIRECRAWL_KEY}}' } },
      { FIRECRAWL_KEY: ' ' },
    ],
    [
      'a reference selects the hosted provider',
      referencedImageCall,
      { IMAGE_PROVIDER: 'falai', IMAGE_KEY: '' },
    ],
  ])('refuses a hosted-key call over the usage limit when %s', async (_case, input, env) => {
    mocks.checkUsageLimits.mockResolvedValue({ isExceeded: true, message: 'Usage limit exceeded' })
    environmentUtilsMockFns.mockGetEffectiveDecryptedEnv.mockResolvedValue(env)

    await expect(run(input)).rejects.toBeInstanceOf(ToolUsageLimitExceededError)
  })

  it.each<[string, Parameters<typeof run>[0], Record<string, string>]>([
    ['the caller brings their own key', { input: { url: 'https://a.co', apiKey: 'sk-own' } }, {}],
    [
      'the caller references a variable holding their own key',
      { input: { url: 'https://a.co', apiKey: '{{FIRECRAWL_KEY}}' } },
      { FIRECRAWL_KEY: 'fc-own' },
    ],
    [
      'the reference pads the variable name',
      { input: { url: 'https://a.co', apiKey: '{{ FIRECRAWL_KEY }}' } },
      { FIRECRAWL_KEY: 'fc-own' },
    ],
    [
      'a reference selects a provider Sim does not host',
      referencedImageCall,
      { IMAGE_PROVIDER: 'openai', IMAGE_KEY: '' },
    ],
    [
      'the tool has no hosted key',
      { toolId: 'zendesk_get_ticket', input: { ticketId: '4', subdomain: 'a', apiToken: 't' } },
      {},
    ],
  ])('does not gate on usage when %s', async (_case, input, env) => {
    mocks.checkUsageLimits.mockResolvedValue({ isExceeded: true, message: 'Usage limit exceeded' })
    environmentUtilsMockFns.mockGetEffectiveDecryptedEnv.mockResolvedValue(env)

    await expect(run(input)).resolves.toMatchObject({ status: 'succeeded' })
  })

  /**
   * The provider already ran and already charged Sim's key, so losing the
   * ledger row must not also lose the caller's result.
   */
  it('still answers when metering fails', async () => {
    mocks.executeRegistryTool.mockResolvedValue({
      success: true,
      output: { cost: { total: 0.004 } },
    })
    mocks.recordUsage.mockRejectedValue(new Error('ledger unavailable'))

    await expect(run()).resolves.toMatchObject({ status: 'succeeded' })
  })
})
