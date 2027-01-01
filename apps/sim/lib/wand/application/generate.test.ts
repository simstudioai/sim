/**
 * @vitest-environment node
 */
import {
  envFlagsMockFns,
  permissionGroupScopeMock,
  permissionGroupScopeMockFns,
  resetEnvFlagsMock,
  resetEnvMock,
  setEnv,
  setEnvFlags,
} from '@sim/testing'
import { createSessionPrincipal } from '@sim/testing/factories/principal.factory'
import { apiKeyByokMock, apiKeyByokMockFns } from '@sim/testing/mocks/api-key-byok.mock'
import {
  billingAttributionMock,
  billingAttributionMockFns,
} from '@sim/testing/mocks/billing-attribution.mock'
import { billingThresholdMock } from '@sim/testing/mocks/billing-threshold.mock'
import {
  billingUsageLogMock,
  billingUsageLogMockFns,
} from '@sim/testing/mocks/billing-usage-log.mock'
import { providersMock, providersMockFns } from '@sim/testing/mocks/providers.mock'
import { workspaceAuthzMock, workspaceAuthzMockFns } from '@sim/testing/mocks/workspace-authz.mock'
import { workspaceContextMock } from '@sim/testing/mocks/workspace-context.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockEnrichTableSchema } = vi.hoisted(() => ({ mockEnrichTableSchema: vi.fn() }))

vi.mock('@sim/platform-authz/workspace', () => workspaceAuthzMock)
vi.mock('@/lib/permission-groups/config-scope.server', () => permissionGroupScopeMock)
vi.mock('@/lib/workspaces/application/context', () => workspaceContextMock)
vi.mock('@/lib/billing/core/attribution', () => billingAttributionMock)
vi.mock('@/lib/billing/core/usage-log', () => billingUsageLogMock)
vi.mock('@/lib/billing/threshold-billing', () => billingThresholdMock)
vi.mock('@/lib/api-key/byok', () => apiKeyByokMock)
vi.mock('@/providers', () => providersMock)
vi.mock('@/lib/table/llm/wand', () => ({ enrichTableSchema: mockEnrichTableSchema }))

import { UserFailure } from '@/lib/core/errors/user-failure'
import { DEFAULT_PERMISSION_GROUP_CONFIG } from '@/lib/permission-groups/fields'
import { generateWandInWorkspace, WandNotConfiguredError } from '@/lib/wand/application/generate'
import type { StreamingExecution } from '@/executor/types'
import { calculateBillableModelCost } from '@/providers/cost-policy'
import type { AgentStreamEvent } from '@/providers/stream-events'
import { PROVIDER_PLACEHOLDER_KEY } from '@/providers/utils'

const TABLE_SCHEMA = 'Table schema for orders:\n- secret_margin (number)'
const BEDROCK_SONNET = 'bedrock/anthropic.claude-sonnet-5-5'
const executeProvider = providersMockFns.mockExecuteProviderRequest

function generate(overrides: { stream?: boolean } = {}) {
  return generateWandInWorkspace.execute({
    principal: createSessionPrincipal(),
    input: {
      workspaceId: 'workspace-1',
      prompt: 'Filter to big orders',
      stream: overrides.stream ?? false,
      history: [],
      generationType: 'table-schema',
      wandContext: { tableId: 'table-1' },
      requestId: 'request-1',
    },
  })
}

/** The provider, model and key wand handed the shared provider layer. */
function providerCall() {
  const [providerId, request] = executeProvider.mock.calls[0]
  return {
    providerId,
    model: request.model,
    apiKey: request.apiKey,
    stream: request.stream ?? false,
  }
}

/**
 * A provider stream that answers `texts` as agent events, settling its token usage and the cost
 * the provider layer prices for gpt-6-luna when it finishes, as the shared provider layer does.
 */
function streamingAnswer(texts: string[]): StreamingExecution {
  const execution: StreamingExecution['execution'] = {
    success: true,
    output: { tokens: { input: 0, output: 0, total: 0 } },
    logs: [],
  }
  const stream = new ReadableStream<AgentStreamEvent>({
    start(controller) {
      for (const text of texts) controller.enqueue({ type: 'text_delta', text })
      execution.output.tokens = { input: 1_000, output: 2_000, total: 3_000 }
      execution.output.cost = calculateBillableModelCost('gpt-6-luna', 1_000, 2_000)
      controller.close()
    },
  })
  return { stream, streamFormat: 'agent-events-v1', execution }
}

/** The SSE events a streamed wand response carries, parsed. */
async function sseEvents(result: Awaited<ReturnType<typeof generate>>): Promise<unknown[]> {
  if (result.kind !== 'stream') throw new Error('Expected a stream')
  const text = await new Response(result.body).text()
  return text
    .split('\n\n')
    .filter(Boolean)
    .map((event) => JSON.parse(event.replace(/^data: /, '')))
}

beforeEach(async () => {
  // The shared key resolver runs for real: its own BYOK lookups read the mocked database, which
  // holds no keys. Only the direct workspace-key lookup wand makes for OpenAI is stubbed.
  const { getApiKeyWithBYOK } =
    await vi.importActual<typeof import('@/lib/api-key/byok')>('@/lib/api-key/byok')
  apiKeyByokMockFns.mockGetApiKeyWithBYOK.mockImplementation(getApiKeyWithBYOK)
  workspaceAuthzMockFns.mockResolveEffectiveWorkspacePermission.mockResolvedValue('read')
  apiKeyByokMockFns.mockGetBYOKKey.mockResolvedValue(null)
  billingAttributionMockFns.mockResolveBillingAttribution.mockResolvedValue({
    actorUserId: 'user-1',
    workspaceId: 'workspace-1',
    billingEntity: { type: 'user', id: 'user-1' },
    billingPeriod: { start: '2026-12-01T00:00:00.000Z', end: '2027-01-01T00:00:00.000Z' },
  })
  billingAttributionMockFns.mockCheckAttributedBillingBlocks.mockResolvedValue({ blocked: false })
  billingAttributionMockFns.mockCheckAttributedUsageLimits.mockResolvedValue({ isExceeded: false })
  permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue(null)
  mockEnrichTableSchema.mockResolvedValue(TABLE_SCHEMA)
  executeProvider.mockResolvedValue({ content: 'amount > 100', model: 'gpt-6-luna' })
})

afterEach(() => {
  resetEnvMock()
  resetEnvFlagsMock()
})

describe('generateWandInWorkspace table-schema context', () => {
  beforeEach(() => {
    apiKeyByokMockFns.mockGetBYOKKey.mockResolvedValue({ apiKey: 'sk-byok' })
  })

  it('includes the table schema for a member whose group allows tables', async () => {
    await generate()

    expect(executeProvider.mock.calls[0][1].systemPrompt).toContain('secret_margin')
  })

  it('omits the table schema for a member whose group withholds tables', async () => {
    permissionGroupScopeMockFns.mockResolvePermissionGroupConfig.mockResolvedValue({
      ...DEFAULT_PERMISSION_GROUP_CONFIG,
      hideTablesTab: true,
    })

    await generate()

    expect(executeProvider.mock.calls[0][1].systemPrompt).not.toContain('secret_margin')
  })
})

describe('generateWandInWorkspace model selection', () => {
  it('streams from OpenAI gpt-6-luna on OPENAI_API_KEY by default, recording the cost the provider priced', async () => {
    setEnv({ OPENAI_API_KEY: 'sk-platform' })
    setEnvFlags({ isBillingEnabled: true })
    executeProvider.mockResolvedValue(streamingAnswer(['0 9 ', '* * 1-5']))

    const events = await sseEvents(await generate({ stream: true }))

    expect(providerCall()).toEqual({
      providerId: 'openai',
      model: 'gpt-6-luna',
      apiKey: 'sk-platform',
      stream: true,
    })
    expect(events).toEqual([{ chunk: '0 9 ' }, { chunk: '* * 1-5' }, { done: true }])
    const [usage] = billingUsageLogMockFns.mockRecordUsage.mock.calls[0]
    expect(usage.entries).toEqual([
      expect.objectContaining({
        source: 'wand',
        description: 'gpt-6-luna',
        // gpt-6-luna lists at $0.10 input and $0.50 output per million tokens.
        cost: (1_000 / 1e6) * 0.1 + (2_000 / 1e6) * 0.5,
        metadata: { inputTokens: 1_000, outputTokens: 2_000 },
      }),
    ])
  })

  it("runs on the workspace's OpenAI key, unbilled, when it has one", async () => {
    setEnv({ OPENAI_API_KEY: 'sk-platform' })
    setEnvFlags({ isBillingEnabled: true })
    apiKeyByokMockFns.mockGetBYOKKey.mockResolvedValue({ apiKey: 'sk-byok' })
    executeProvider.mockResolvedValue({
      content: 'amount > 100',
      model: 'gpt-6-luna',
      tokens: { input: 10, output: 5, total: 15 },
      cost: calculateBillableModelCost('gpt-6-luna', 10, 5),
    })

    const result = await generate()

    expect(result).toEqual({ kind: 'content', content: 'amount > 100' })
    expect(providerCall()).toMatchObject({ providerId: 'openai', apiKey: 'sk-byok' })
    expect(billingUsageLogMockFns.mockRecordUsage.mock.calls[0][0].entries[0].cost).toBe(0)
  })

  it("runs Sim's Azure OpenAI deployment on WAND_OPENAI_MODEL_NAME when configured", async () => {
    setEnv({
      OPENAI_API_KEY: 'sk-platform',
      AZURE_OPENAI_API_KEY: 'azure-key',
      AZURE_OPENAI_ENDPOINT: 'https://sim.openai.azure.com',
      AZURE_OPENAI_API_VERSION: '2024-07-01-preview',
      WAND_OPENAI_MODEL_NAME: 'wand-gpt-4o',
    })

    await generate()

    expect(providerCall()).toEqual({
      providerId: 'azure-openai',
      model: 'azure/wand-gpt-4o',
      apiKey: 'azure-key',
      stream: false,
    })
  })

  it("bills Sim's Azure OpenAI deployment under its model name, cache reads at the cache rate", async () => {
    setEnv({
      AZURE_OPENAI_API_KEY: 'azure-key',
      AZURE_OPENAI_ENDPOINT: 'https://sim.openai.azure.com',
      AZURE_OPENAI_API_VERSION: '2024-07-01-preview',
    })
    setEnvFlags({ isBillingEnabled: true })
    executeProvider.mockResolvedValue({
      content: 'amount > 100',
      model: 'azure/gpt-4o',
      tokens: { input: 1_000, cacheRead: 4_000, output: 2_000, total: 7_000 },
      // The provider layer prices azure/<deployment> as a model Sim does not host.
      cost: { input: 0, output: 0, total: 0 },
    })

    await generate()

    const [entry] = billingUsageLogMockFns.mockRecordUsage.mock.calls[0][0].entries
    // gpt-4o: $2.50 input, $1.25 cached input, $10 output per million tokens.
    expect(entry).toMatchObject({
      description: 'gpt-4o',
      cost: (1_000 / 1e6) * 2.5 + (4_000 / 1e6) * 1.25 + (2_000 / 1e6) * 10,
      metadata: { inputTokens: 5_000, outputTokens: 2_000 },
    })
  })

  it('bills an Azure deployment the catalog does not price at the fallback rates, never at $0', async () => {
    setEnv({
      AZURE_OPENAI_API_KEY: 'azure-key',
      AZURE_OPENAI_ENDPOINT: 'https://sim.openai.azure.com',
      AZURE_OPENAI_API_VERSION: '2024-07-01-preview',
      WAND_OPENAI_MODEL_NAME: 'wand-prod',
    })
    setEnvFlags({ isBillingEnabled: true })
    executeProvider.mockResolvedValue({
      content: 'amount > 100',
      model: 'azure/wand-prod',
      tokens: { input: 1_000_000, cacheRead: 1_000_000, output: 2_000_000, total: 4_000_000 },
      cost: { input: 0, output: 0, total: 0 },
    })

    await generate()

    const [entry] = billingUsageLogMockFns.mockRecordUsage.mock.calls[0][0].entries
    // Every prompt token, cached ones included, at $0.005 and output at $0.015 per million.
    expect(entry).toMatchObject({ description: 'wand-prod', cost: 2 * 0.005 + 2 * 0.015 })
  })

  it('bills a stream the client cancels on its estimated usage', async () => {
    setEnv({ OPENAI_API_KEY: 'sk-platform' })
    setEnvFlags({ isBillingEnabled: true })
    const execution: StreamingExecution['execution'] = {
      success: true,
      output: { tokens: { input: 0, output: 0, total: 0 } },
      logs: [],
    }
    executeProvider.mockResolvedValue({
      // Never finishes, so the provider never reports usage.
      stream: new ReadableStream<AgentStreamEvent>({
        start(controller) {
          controller.enqueue({ type: 'text_delta', text: 'amount > 100 and status = paid' })
        },
      }),
      streamFormat: 'agent-events-v1',
      execution,
    })

    const result = await generate({ stream: true })
    if (result.kind !== 'stream') throw new Error('Expected a stream')
    const reader = result.body.getReader()
    await reader.read()
    await reader.cancel()

    await vi.waitFor(() => expect(billingUsageLogMockFns.mockRecordUsage).toHaveBeenCalledTimes(1))
    const [entry] = billingUsageLogMockFns.mockRecordUsage.mock.calls[0][0].entries
    expect(entry.description).toBe('gpt-6-luna')
    expect(entry.metadata.inputTokens).toBeGreaterThan(0)
    expect(entry.metadata.outputTokens).toBeGreaterThan(0)
    expect(entry.cost).toBeGreaterThan(0)
  })

  it("asks for no more output than the model allows, and gpt-6-luna's usual budget", async () => {
    setEnv({ DEFAULT_MODEL: 'bedrock/meta.llama3-3-70b-instruct-v1:0' })
    setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })

    await generate()
    expect(executeProvider.mock.calls[0][1].maxTokens).toBe(4096)

    executeProvider.mockClear()
    setEnv({ OPENAI_API_KEY: 'sk-platform' })
    await generate()
    expect(executeProvider.mock.calls[0][1]).toMatchObject({
      model: 'gpt-6-luna',
      maxTokens: 10_000,
    })
  })

  it("streams from the allowlisted provider's default on a Bedrock-only deployment", async () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    executeProvider.mockResolvedValue(streamingAnswer(['amount ', '> 100']))

    const events = await sseEvents(await generate({ stream: true }))

    expect(providerCall()).toEqual({
      providerId: 'bedrock',
      model: BEDROCK_SONNET,
      apiKey: PROVIDER_PLACEHOLDER_KEY,
      stream: true,
    })
    expect(events).toEqual([{ chunk: 'amount ' }, { chunk: '> 100' }, { done: true }])
  })

  it('closes a stream that fails midway with the error event the editor reads', async () => {
    setEnv({ OPENAI_API_KEY: 'sk-platform' })
    const streaming = streamingAnswer([])
    streaming.stream = new ReadableStream<AgentStreamEvent>({
      start(controller) {
        controller.enqueue({ type: 'text_delta', text: 'amount' })
        controller.error(new Error('upstream reset'))
      },
    })
    executeProvider.mockResolvedValue(streaming)

    const events = await sseEvents(await generate({ stream: true }))

    expect(events.at(-1)).toEqual({ error: 'Streaming failed', done: true })
    expect(events).not.toContainEqual({ done: true })
  })

  it('maps a provider failure to its HTTP status for the route', async () => {
    setEnv({ OPENAI_API_KEY: 'sk-platform' })
    executeProvider.mockRejectedValue(
      new Error('Provider failed', { cause: new Error('OpenAI API error (429): slow down') })
    )

    const error = await generate().catch((e) => e)

    expect(error).toMatchObject({ status: 429, providerId: 'openai', model: 'gpt-6-luna' })
  })

  it('runs DEFAULT_MODEL on its platform key when OpenAI has no key', async () => {
    setEnv({ DEFAULT_MODEL: 'claude-sonnet-5-5', ANTHROPIC_API_KEY_1: 'sk-ant' })

    await generate()

    expect(providerCall()).toMatchObject({
      providerId: 'anthropic',
      model: 'claude-sonnet-5-5',
      apiKey: 'sk-ant',
    })
  })

  it("runs DEFAULT_MODEL on its provider's env key, which only the shared resolver knows", async () => {
    setEnv({ DEFAULT_MODEL: 'together/moonshotai/Kimi-K3.1-Pro', TOGETHER_API_KEY: 'tg-env' })

    await generate()

    expect(providerCall()).toMatchObject({
      providerId: 'together',
      model: 'together/moonshotai/Kimi-K3.1-Pro',
      apiKey: 'tg-env',
    })
  })

  it("refuses with the provider's reason when it cannot sign for the default model", async () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['bedrock'])
    executeProvider.mockRejectedValue(
      new Error('Provider failed', {
        cause: new UserFailure(
          'This deployment does not lend its AWS credentials to Bedrock calls.'
        ),
      })
    )

    const error = await generate().catch((e) => e)

    expect(error).toBeInstanceOf(WandNotConfiguredError)
    expect(error.message).toContain('does not lend its AWS credentials')
  })

  it('refuses before calling any model when the deployment allows none, a workspace key included', async () => {
    envFlagsMockFns.getAllowedModelProvidersFromEnv.mockReturnValue(['cohere'])
    apiKeyByokMockFns.mockGetBYOKKey.mockResolvedValue({ apiKey: 'sk-byok' })

    const error = await generate().catch((e) => e)

    expect(error).toBeInstanceOf(WandNotConfiguredError)
    expect(error.message).toContain('ALLOWED_MODEL_PROVIDERS')
    expect(executeProvider).not.toHaveBeenCalled()
  })
})
