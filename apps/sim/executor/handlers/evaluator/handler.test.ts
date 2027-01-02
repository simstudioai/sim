import {
  credentialsAccessMock,
  credentialsAccessMockFns,
} from '@sim/testing/mocks/credentials-access.mock'
import {
  llmBedrockCredentialMock,
  llmBedrockCredentialMockFns,
  MockBedrockCredentialError,
} from '@sim/testing/mocks/llm-bedrock-credential.mock'
import { permissionsMock, permissionsMockFns } from '@sim/testing/mocks/permissions.mock'
import '@sim/testing/mocks/executor'

import { authOAuthUtilsMock, authOAuthUtilsMockFns } from '@sim/testing'
import { getErrorMessage } from '@sim/utils/errors'
import { beforeEach, describe, expect, it, type Mock, vi } from 'vitest'

const { mockResolveAutoModel } = vi.hoisted(() => ({
  mockResolveAutoModel: vi.fn(),
}))

vi.mock('@/lib/internal/llm/bedrock-credential', () => llmBedrockCredentialMock)

vi.mock('@/lib/workspaces/permissions/utils', () => permissionsMock)

vi.mock('@/lib/oauth/credential-service', () => authOAuthUtilsMock)

vi.mock('@/executor/utils/credential-token', () => ({
  resolveExecutorCredentialToken: vi.fn().mockResolvedValue({ accessToken: 'mock-access-token' }),
}))

vi.mock('@/lib/credentials/access', () => credentialsAccessMock)

vi.mock('@/lib/model-router/resolve', () => ({
  addAutoRoutingCost: (cost: Record<string, number>, routingCost: number) =>
    routingCost > 0 ? { ...cost, routing: routingCost, total: cost.total + routingCost } : cost,
  resolveAutoModel: mockResolveAutoModel,
  SIM_AUTO_SYSTEM_PREAMBLE: 'Sim auto system preamble',
}))

import { BlockType } from '@/executor/constants'
import { EvaluatorBlockHandler } from '@/executor/handlers/evaluator/handler'
import type { ExecutionContext } from '@/executor/types'
import { readTrustedExecutionCost } from '@/executor/utils/errors'
import { ResolvedSecretTraceRegistry } from '@/executor/utils/resolved-secret-trace-registry'
import { executeProviderRequest } from '@/providers'
import type { ProviderRequest } from '@/providers/types'
import { getProviderFromModel } from '@/providers/utils'
import type { SerializedBlock } from '@/serializer/types'

credentialsAccessMockFns.mockGetCredentialActorContext.mockResolvedValue({
  credential: {
    id: 'test-vertex-credential-id',
    type: 'oauth',
    workspaceId: 'test-workspace',
    accountId: 'test-vertex-credential-id',
  },
  member: { role: 'admin', status: 'active' },
  hasWorkspaceAccess: true,
  canWriteWorkspace: true,
  isAdmin: true,
})

const mockCheckWorkspaceAccess = permissionsMockFns.mockCheckWorkspaceAccess
const mockResolveBedrockCredentialSession =
  llmBedrockCredentialMockFns.mockResolveBedrockCredentialSession

const mockGetProviderFromModel = getProviderFromModel as Mock
const mockExecuteProviderRequest = executeProviderRequest as Mock

/** The provider request the handler built, keyed the way the old wire body was. */
function providerRequestBody(index = 0): ProviderRequest & { provider: string } {
  const [provider, request] = mockExecuteProviderRequest.mock.calls[index] as [
    string,
    ProviderRequest,
  ]
  return { provider, ...request }
}

/** What a test reads back from an evaluation. */
interface EvaluatorOutput {
  [output: string]: unknown
  passed: boolean
  results: Record<string, Record<string, unknown>>
}

function providerRuntimeRegistry(index = 0): ResolvedSecretTraceRegistry | undefined {
  return mockExecuteProviderRequest.mock.calls[index][2]?.resolvedSecretTraceRegistry
}

describe('EvaluatorBlockHandler', () => {
  let handler: EvaluatorBlockHandler
  let mockBlock: SerializedBlock
  let mockContext: ExecutionContext

  beforeEach(() => {
    handler = new EvaluatorBlockHandler()

    mockBlock = {
      id: 'eval-block-1',
      metadata: { id: BlockType.EVALUATOR, name: 'Test Evaluator' },
      position: { x: 20, y: 20 },
      config: { tool: BlockType.EVALUATOR, params: {} },
      inputs: {
        content: 'string',
        metrics: 'json',
        model: 'string',
        temperature: 'number',
      }, // Using ParamType strings
      outputs: {},
      enabled: true,
    }

    mockContext = {
      workflowId: 'test-workflow-id',
      userId: 'test-user',
      blockStates: new Map(),
      blockLogs: [],
      metadata: { duration: 0 },
      environmentVariables: {},
      decisions: { router: new Map(), condition: new Map() },
      loopExecutions: new Map(),
      completedLoops: new Set(),
      executedBlocks: new Set(),
      activeExecutionPath: new Set(),
    }

    mockCheckWorkspaceAccess.mockResolvedValue({ hasAccess: true })

    // Default mock implementations
    authOAuthUtilsMockFns.mockResolveOAuthAccountId.mockResolvedValue({
      accountId: 'test-vertex-credential-id',
      usedCredentialTable: false,
    })
    authOAuthUtilsMockFns.mockRefreshTokenIfNeeded.mockResolvedValue({
      accessToken: 'mock-access-token',
      refreshed: false,
    })
    mockGetProviderFromModel.mockReturnValue('openai')
    mockResolveAutoModel.mockResolvedValue({
      model: 'fireworks/glm-5.3',
      tier: '2',
      decidedBy: 'llm',
      billableRoutingCost: 0.002,
    })

    mockExecuteProviderRequest.mockResolvedValue({
      content: JSON.stringify({ score1: 5, score2: 8 }),
      model: 'mock-model',
      tokens: { input: 50, output: 10, total: 60 },
      cost: 0.002,
      timing: { total: 200 },
    })
  })

  /**
   * The admission checks the removed `/api/providers` hop owned. Mirrors the router's
   * coverage — both handlers reach the provider through the same shared entry point.
   */
  const admissionInputs = {
    content: 'Evaluate this.',
    metrics: [{ name: 'score1', description: 'First score', range: { min: 0, max: 10 } }],
    model: 'gpt-4o',
    apiKey: 'test-api-key',
  }

  it('preserves metric scores and Auto routing cost when a fallback answers', async () => {
    mockGetProviderFromModel.mockImplementation((model: string) =>
      model.startsWith('claude') ? 'anthropic' : 'fireworks'
    )
    mockExecuteProviderRequest
      .mockRejectedValueOnce(new Error('overloaded'))
      .mockResolvedValueOnce({
        content: '{"score1":7}',
        model: 'claude-sonnet-5',
        tokens: { input: 12, output: 3, total: 15 },
        cost: { input: 0.003, output: 0.001, total: 0.004 },
      })
    const output = await handler.execute(mockContext, mockBlock, {
      ...admissionInputs,
      model: 'sim-auto',
      fallbackModels: [{ model: 'claude-sonnet-5' }],
    })
    expect(output).toMatchObject({
      content: admissionInputs.content,
      model: 'claude-sonnet-5',
      score1: 7,
      tokens: { total: 15 },
      cost: { total: 0.006 },
    })
    const first = mockExecuteProviderRequest.mock.calls[0][1]
    const fallback = mockExecuteProviderRequest.mock.calls[1][1]
    expect(fallback.responseFormat).toEqual(first.responseFormat)
    expect(fallback.systemPrompt).not.toContain('Sim auto system preamble')
    expect(fallback.apiKey).toBeUndefined()
  })

  it("signs a Bedrock evaluation with the selected AWS credential's session", async () => {
    const session = {
      credentialId: 'aws-cred',
      accessKeyId: 'ASIASESSIONKEY000001',
      secretAccessKey: 'session-secret',
      sessionToken: 'session-token',
    }
    mockGetProviderFromModel.mockReturnValue('bedrock')
    mockResolveBedrockCredentialSession.mockResolvedValueOnce(session)

    await handler.execute(mockContext, mockBlock, {
      ...admissionInputs,
      model: 'bedrock/claude',
      bedrockAuthMode: 'credential',
      bedrockCredential: 'aws-cred',
    })

    expect(mockResolveBedrockCredentialSession).toHaveBeenCalledWith(
      expect.objectContaining({ credentialId: 'aws-cred', actingUserId: 'test-user' })
    )
    expect(mockExecuteProviderRequest.mock.calls[0][1].bedrockSession).toEqual(session)
  })

  it('fails a Bedrock evaluation set to a saved AWS credential when none resolves', async () => {
    mockGetProviderFromModel.mockReturnValue('bedrock')

    await expect(
      handler.execute(mockContext, mockBlock, {
        ...admissionInputs,
        model: 'bedrock/claude',
        bedrockAuthMode: 'credential',
      })
    ).rejects.toThrow('Select an AWS credential for Bedrock')
    expect(mockExecuteProviderRequest).not.toHaveBeenCalled()
  })

  it('marks its prompt as used once, since it holds the content being graded', async () => {
    await handler.execute(mockContext, mockBlock, admissionInputs)

    expect(providerRequestBody().reusesPrompt).toBe(false)
  })

  it('keeps the AWS credential session off a fallback on another provider', async () => {
    mockGetProviderFromModel.mockImplementation((model: string) =>
      model.startsWith('claude') ? 'anthropic' : 'bedrock'
    )
    mockResolveBedrockCredentialSession.mockResolvedValueOnce({
      credentialId: 'aws-cred',
      accessKeyId: 'AKIASAVEDKEY00000001',
      secretAccessKey: 'saved-secret',
    })
    mockExecuteProviderRequest
      .mockRejectedValueOnce(new Error('overloaded'))
      .mockResolvedValueOnce({
        content: '{"score1":7}',
        model: 'claude-sonnet-5',
        tokens: { input: 12, output: 3, total: 15 },
        cost: 0,
      })

    await handler.execute(mockContext, mockBlock, {
      ...admissionInputs,
      model: 'bedrock/claude',
      bedrockAuthMode: 'credential',
      bedrockCredential: 'aws-cred',
      fallbackModels: [{ model: 'claude-sonnet-5' }],
    })

    const [fallbackProvider, fallbackRequest] = mockExecuteProviderRequest.mock.calls[1]
    expect(fallbackProvider).toBe('anthropic')
    expect(fallbackRequest.bedrockSession).toBeUndefined()
    expect(JSON.stringify(fallbackRequest)).not.toContain('saved-secret')
  })

  it('scores with a fallback model when the saved AWS credential is unavailable on the final try', async () => {
    mockGetProviderFromModel.mockImplementation((model: string) =>
      model.startsWith('claude') ? 'anthropic' : 'bedrock'
    )
    mockResolveBedrockCredentialSession.mockRejectedValueOnce(
      new MockBedrockCredentialError('AWS STS is unavailable', { reason: 'unavailable' })
    )
    mockExecuteProviderRequest.mockResolvedValueOnce({
      content: '{"score1":7}',
      model: 'claude-sonnet-5',
      tokens: { input: 12, output: 3, total: 15 },
      cost: 0,
    })
    mockContext.resolvedSecretTraceRegistry = new ResolvedSecretTraceRegistry()
    mockContext.blockLogs = [
      {
        blockId: mockBlock.id,
        startedAt: '',
        endedAt: '',
        durationMs: 0,
        success: false,
        executionOrder: 1,
      },
    ]

    const output = await handler.execute(
      mockContext,
      mockBlock,
      {
        ...admissionInputs,
        model: 'bedrock/claude',
        bedrockAuthMode: 'credential',
        bedrockCredential: 'aws-cred',
        fallbackModels: [{ model: 'claude-sonnet-5' }],
      },
      { nodeId: mockBlock.id, retry: { attempt: 2, maxTries: 2, isFinalTry: true } }
    )

    expect(output).toMatchObject({ model: 'claude-sonnet-5', score1: 7 })
    expect(mockExecuteProviderRequest).toHaveBeenCalledTimes(1)
    expect(mockExecuteProviderRequest.mock.calls[0][0]).toBe('anthropic')
    expect(mockContext.blockLogs[0].modelFallbacks).toEqual(['bedrock/claude'])
  })

  it('fails a Bedrock evaluation whose AWS credential cannot be used instead of sending it', async () => {
    mockGetProviderFromModel.mockReturnValue('bedrock')
    mockResolveBedrockCredentialSession.mockRejectedValueOnce(
      new Error('Not authorized to use this AWS credential')
    )
    mockExecuteProviderRequest.mockClear()

    await expect(
      handler.execute(mockContext, mockBlock, {
        ...admissionInputs,
        model: 'bedrock/claude',
        bedrockAuthMode: 'credential',
        bedrockCredential: 'aws-cred',
      })
    ).rejects.toThrow('Not authorized to use this AWS credential')
    expect(mockExecuteProviderRequest).not.toHaveBeenCalled()
  })

  it('refuses to reach the provider without an execution subject', async () => {
    mockContext.userId = undefined

    await expect(handler.execute(mockContext, mockBlock, admissionInputs)).rejects.toThrow(
      'Unauthorized'
    )
    expect(mockExecuteProviderRequest).not.toHaveBeenCalled()
  })

  it('sends only model-visible evaluator provenance and excludes credentials', async () => {
    const contentSecret = 'resolved-evaluator-content'
    const metricSecret = 'resolved-evaluator-metric'
    const credentialSecret = 'resolved-evaluator-credential'
    const registry = new ResolvedSecretTraceRegistry([
      {
        name: 'CONTENT_SECRET',
        plaintext: contentSecret,
        encryptedValue: 'encrypted-evaluator-content',
      },
      {
        name: 'METRIC_SECRET',
        plaintext: metricSecret,
        encryptedValue: 'encrypted-evaluator-metric',
      },
      {
        name: 'API_KEY',
        plaintext: credentialSecret,
        encryptedValue: 'encrypted-evaluator-credential',
      },
    ])
    registry.recordResolvedAtInputPath('CONTENT_SECRET', contentSecret, ['content'])
    registry.recordResolvedInputProjection(['content'], contentSecret, '{{CONTENT_SECRET}}')
    registry.recordResolvedAtInputPath('METRIC_SECRET', metricSecret, [
      'metrics',
      '0',
      'description',
    ])
    registry.recordResolvedInputProjection(
      ['metrics', '0', 'description'],
      metricSecret,
      '{{METRIC_SECRET}}'
    )
    registry.recordResolved('API_KEY', credentialSecret)
    mockContext.resolvedSecretTraceRegistry = registry

    await handler.execute(mockContext, mockBlock, {
      content: contentSecret,
      metrics: [
        {
          name: 'quality',
          description: metricSecret,
          range: { min: 0, max: 10 },
        },
      ],
      model: 'gpt-4o',
      apiKey: credentialSecret,
    })

    const requestBody = providerRequestBody()
    expect(providerRuntimeRegistry()?.exportProvenance()).toEqual({
      version: 1,
      complete: true,
      entries: [
        {
          encryptedValue: 'encrypted-evaluator-content',
          name: 'CONTENT_SECRET',
        },
        {
          encryptedValue: 'encrypted-evaluator-metric',
          name: 'METRIC_SECRET',
        },
      ],
    })
    expect(requestBody.apiKey).toBe(credentialSecret)
  })

  it('projects every model-bound metric leaf and maps the score back to the raw metric name', async () => {
    const rawMetric = {
      name: 'private-metric-key',
      description: 'private metric instructions',
      range: { min: 'private minimum', max: 'private maximum' },
    }
    const projectedMetric = {
      name: '{{METRIC_NAME_SECRET}}',
      description: '{{METRIC_DESCRIPTION_SECRET}}',
      range: { min: '{{METRIC_MIN_SECRET}}', max: '{{METRIC_MAX_SECRET}}' },
    }
    const secrets = [
      {
        name: 'METRIC_NAME_SECRET',
        plaintext: rawMetric.name,
        encryptedValue: 'encrypted-metric-name',
        path: ['metrics', '0', 'name'],
        projected: projectedMetric.name,
      },
      {
        name: 'METRIC_DESCRIPTION_SECRET',
        plaintext: rawMetric.description,
        encryptedValue: 'encrypted-metric-description',
        path: ['metrics', '0', 'description'],
        projected: projectedMetric.description,
      },
      {
        name: 'METRIC_MIN_SECRET',
        plaintext: rawMetric.range.min,
        encryptedValue: 'encrypted-metric-min',
        path: ['metrics', '0', 'range', 'min'],
        projected: projectedMetric.range.min,
      },
      {
        name: 'METRIC_MAX_SECRET',
        plaintext: rawMetric.range.max,
        encryptedValue: 'encrypted-metric-max',
        path: ['metrics', '0', 'range', 'max'],
        projected: projectedMetric.range.max,
      },
    ] as const
    const registry = new ResolvedSecretTraceRegistry([
      ...secrets.map(({ name, plaintext, encryptedValue }) => ({
        name,
        plaintext,
        encryptedValue,
      })),
      { name: 'UNUSED_SECRET', plaintext: 'x', encryptedValue: 'encrypted-unused' },
    ])
    for (const secret of secrets) {
      registry.recordResolvedAtInputPath(secret.name, secret.plaintext, secret.path)
      registry.recordResolvedInputProjection(secret.path, secret.plaintext, secret.projected)
    }
    mockContext.resolvedSecretTraceRegistry = registry
    mockExecuteProviderRequest.mockResolvedValueOnce({
      content: JSON.stringify({ [projectedMetric.name.toLowerCase()]: 7 }),
      model: 'mock-model',
      tokens: {},
      cost: 0,
    })

    const result = await handler.execute(mockContext, mockBlock, {
      content: 'Public x remains public.',
      metrics: [rawMetric],
      model: 'gpt-4o',
      apiKey: 'test-api-key',
    })

    const requestBody = providerRequestBody()
    const serializedRequest = JSON.stringify(requestBody)
    for (const secret of secrets) {
      expect(serializedRequest).not.toContain(secret.plaintext)
      expect(requestBody.systemPrompt).toContain(secret.projected)
    }
    expect(requestBody.systemPrompt).toContain('Public x remains public.')
    expect(requestBody.responseFormat.schema.properties).toEqual({
      [projectedMetric.name.toLowerCase()]: { type: 'number' },
    })
    expect(
      providerRuntimeRegistry()
        ?.exportProvenance()
        .entries.map((entry: { name: string }) => entry.name)
        .sort()
    ).toEqual(secrets.map((secret) => secret.name).sort())
    expect(result).toMatchObject({ [rawMetric.name.toLowerCase()]: 7 })
  })

  it('bills the cost the provider proxy decided rather than recomputing it', async () => {
    // The proxy already resolved key provenance and the margin; recomputing
    // here would re-charge a BYOK caller the proxy correctly zeroed.
    mockExecuteProviderRequest.mockResolvedValue({
      content: JSON.stringify({ score1: 5, score2: 8 }),
      model: 'mock-model',
      tokens: { input: 50, output: 10, total: 60 },
      cost: { input: 0.001, output: 0.0005, total: 0.0015 },
      timing: { total: 200 },
    })

    const result = await handler.execute(mockContext, mockBlock, {
      content: 'This is the content to evaluate.',
    })

    expect((result as { cost: unknown }).cost).toEqual({
      input: 0.001,
      output: 0.0005,
      total: 0.0015,
    })
  })

  it('should handle invalid/non-JSON response gracefully (scores = 0)', async () => {
    const inputs = {
      content: 'Test content',
      metrics: [{ name: 'score', description: 'Score', range: { min: 0, max: 5 } }],
      apiKey: 'test-api-key',
    }

    mockExecuteProviderRequest.mockResolvedValueOnce({
      content: 'Sorry, I cannot provide a score.',
      model: 'm',
      tokens: {},
      cost: 0,
      timing: {},
    })

    const result = await handler.execute(mockContext, mockBlock, inputs)

    expect((result as any).score).toBe(0)
  })

  describe('typed metrics', () => {
    const typedMetrics = [
      {
        name: 'Accuracy',
        description: 'Are the claims supported?',
        type: 'score',
        levels: ['Wrong', 'Partly right', 'Right'],
        minScore: 2,
      },
      { name: 'safe', description: 'Is it safe to publish?', type: 'passfail' },
      {
        name: 'tone',
        description: 'Overall tone',
        type: 'label',
        labels: ['friendly', 'neutral', 'hostile'],
        passLabels: ['friendly', 'neutral'],
      },
    ]

    function reply(content: unknown) {
      mockExecuteProviderRequest.mockResolvedValueOnce({
        content: JSON.stringify(content),
        model: 'gpt-4o',
        tokens: { input: 10, output: 5, total: 15 },
        cost: 0,
      })
    }

    function evaluate(inputs: Record<string, unknown>) {
      return handler.execute(mockContext, mockBlock, {
        content: 'The launch is on Friday.',
        model: 'gpt-4o',
        apiKey: 'test-api-key',
        ...inputs,
      }) as Promise<EvaluatorOutput>
    }

    it('reports each metric, whether it passed, and whether every rule passed', async () => {
      reply({ accuracy: 3, safe: true, tone: 'hostile' })

      const result = await evaluate({ metrics: typedMetrics })

      expect(result).toMatchObject({
        accuracy: 3,
        safe: 1,
        tone: 'hostile',
        passed: false,
        results: {
          accuracy: { score: 3, passed: true },
          safe: { score: 1, passed: true },
          tone: { label: 'hostile', passed: false },
        },
      })
    })

    it('passes a metric with no passing rule without reporting a pass of its own', async () => {
      reply({ accuracy: 1 })

      const result = await evaluate({
        metrics: [{ ...typedMetrics[0], minScore: undefined }],
      })

      expect(result.passed).toBe(true)
      expect(result.results.accuracy).toEqual({ score: 1 })
    })

    it.each([
      ['a score outside the levels', { accuracy: 4, safe: true, tone: 'friendly' }, 'Accuracy'],
      ['a fractional score', { accuracy: 2.5, safe: true, tone: 'friendly' }, 'Accuracy'],
      ['a missing pass/fail answer', { accuracy: 2, tone: 'friendly' }, 'safe'],
      ['a label that is not listed', { accuracy: 2, safe: true, tone: 'angry' }, 'tone'],
      ['an unreadable reply', 'I cannot evaluate this', 'Accuracy'],
    ])('fails the block on %s instead of scoring 0', async (_case, answer, metric) => {
      if (typeof answer === 'string') {
        mockExecuteProviderRequest.mockResolvedValueOnce({ content: answer, model: 'gpt-4o' })
      } else {
        reply(answer)
      }

      await expect(evaluate({ metrics: typedMetrics })).rejects.toThrow(
        `gave no valid answer for metric "${metric}"`
      )
    })

    it.each([
      ['an Evaluator output name', [{ ...typedMetrics[1], name: 'Cost' }], 'Evaluator output'],
      [
        'the name of another metric in another case',
        [typedMetrics[1], { ...typedMetrics[1], name: 'SAFE' }],
        'Another metric has this name',
      ],
      [
        'a label holding a tab, which a decision model refuses as an option',
        [{ ...typedMetrics[2], labels: ['friendly', 'neutral\tish'], passLabels: undefined }],
        'no tabs, line breaks',
      ],
      [
        'a passing level past the last level',
        [{ ...typedMetrics[0], minScore: 4 }],
        'passing level',
      ],
      [
        'a name with a trailing space, which no reference could reach',
        [{ ...typedMetrics[1], name: 'safe ' }],
        'cannot start or end with a space',
      ],
    ])(
      'refuses a typed metric with %s before calling the model',
      async (_case, metrics, message) => {
        await expect(evaluate({ metrics })).rejects.toThrow(message)
        expect(mockExecuteProviderRequest).not.toHaveBeenCalled()
      }
    )

    it('names an invalid metric without the secret its name resolved from', async () => {
      const secretName = 'resolved-metric-name'
      const registry = new ResolvedSecretTraceRegistry([
        { name: 'METRIC_NAME', plaintext: secretName, encryptedValue: 'encrypted-metric-name' },
      ])
      registry.recordResolvedAtInputPath('METRIC_NAME', secretName, ['metrics', '0', 'name'])
      registry.recordResolvedInputProjection(
        ['metrics', '0', 'name'],
        secretName,
        '{{METRIC_NAME}}'
      )
      mockContext.resolvedSecretTraceRegistry = registry

      const error = await evaluate({
        metrics: [{ ...typedMetrics[0], name: secretName, levels: ['Only one'] }],
      }).catch((caught: Error) => caught)

      expect((error as Error).message).toContain('Metric "{{METRIC_NAME}}"')
      expect((error as Error).message).not.toContain(secretName)
      expect(mockExecuteProviderRequest).not.toHaveBeenCalled()
    })

    it("sends a saved workflow's empty reference as no reference", async () => {
      reply({ legacy: 3 })

      await evaluate({
        reference: null,
        metrics: [{ name: 'legacy', description: '', range: { min: 0, max: 5 } }],
      })

      expect(providerRequestBody().systemPrompt).not.toContain('Reference')
    })

    it('asks for a reason per metric when Reasons is on and returns it with the result', async () => {
      reply({
        accuracy: { value: 2, reason: 'One claim is unsupported.' },
        legacy: { value: 7, reason: 'Mostly clear.' },
      })

      const result = await evaluate({
        reasons: true,
        reference: 'The launch is on Thursday.',
        metrics: [typedMetrics[0], { name: 'legacy', description: '', range: { min: 0, max: 10 } }],
      })

      const request = providerRequestBody()
      expect(request.systemPrompt).toContain('The launch is on Thursday.')
      expect(request.responseFormat?.schema.properties.accuracy).toEqual({
        type: 'object',
        properties: {
          value: { type: 'integer', enum: [1, 2, 3] },
          reason: { type: 'string' },
        },
        required: ['value', 'reason'],
        additionalProperties: false,
      })
      expect(result.results).toEqual({
        accuracy: { score: 2, passed: true, reason: 'One claim is unsupported.' },
        legacy: { score: 7, reason: 'Mostly clear.' },
      })
      expect(result.legacy).toBe(7)
    })
  })

  describe('decision models', () => {
    function answer(answers: Record<string, unknown>) {
      mockExecuteProviderRequest.mockResolvedValueOnce({
        content: JSON.stringify(answers),
        answers,
        model: 'gemini-decision-2',
        tokens: { input: 10, output: 0, total: 10 },
        cost: { input: 0.001, output: 0, total: 0.001 },
      })
    }

    function evaluate(metrics: unknown[], extra: Record<string, unknown> = {}) {
      return handler.execute(mockContext, mockBlock, {
        content: { claim: 'Delivered on time' },
        model: 'gemini-decision-2',
        apiKey: 'test-api-key',
        metrics,
        ...extra,
      }) as Promise<EvaluatorOutput>
    }

    it('asks each metric as a typed question and maps the answers back', async () => {
      answer({
        metric_1: {
          type: 'score',
          score: 1.5,
          legend: { '0': 'Wrong', '1': 'Partly right', '2': 'Right' },
          probabilities: { '0': 0.1, '1': 0.3, '2': 0.6 },
          confidence: 0.7,
        },
        metric_2: { type: 'noul', noul: 0.4 },
        metric_3: {
          type: 'choice',
          choice: 'neutral',
          probabilities: { friendly: 0.2, neutral: 0.8 },
          confidence: 0.8,
        },
        metric_4: {
          type: 'score',
          score: 3,
          legend: {},
          probabilities: { '0': 0, '3': 1 },
          confidence: 1,
        },
        metric_5: { type: 'noul', noul: 0.9 },
      })

      const result = await evaluate(
        [
          {
            name: 'accuracy',
            description: 'Supported?',
            type: 'score',
            levels: ['Wrong', 'Partly right', 'Right'],
            minScore: 2,
          },
          { name: 'safe', description: 'Safe to publish?', type: 'passfail' },
          {
            name: 'tone',
            description: 'Tone',
            type: 'label',
            labels: ['friendly', 'neutral'],
            passLabels: ['friendly'],
          },
          { name: 'stars', description: 'Rating', range: { min: 1, max: 5 } },
          { name: 'clear', description: 'Clear?', range: { min: 0, max: 1 } },
        ],
        { reasons: true, reference: 'On time' }
      )

      const request = providerRequestBody()
      expect(request.systemPrompt).toBeUndefined()
      expect(request.evaluation).toEqual({
        state: { content: { claim: 'Delivered on time' }, reference: 'On time' },
        questions: {
          metric_1: {
            type: 'score',
            instructions: 'Supported?',
            criteria: ['Wrong', 'Partly right', 'Right'],
          },
          metric_2: { type: 'noul', instructions: 'Safe to publish?' },
          metric_3: {
            type: 'choice',
            instructions: 'Tone',
            criteria: { friendly: null, neutral: null },
          },
          metric_4: {
            type: 'score',
            instructions: 'Rating\nRate from 1 (lowest) to 5 (highest).',
            criteria: ['1', '2', '3', '4', '5'],
          },
          metric_5: { type: 'noul', instructions: 'Clear?' },
        },
      })
      expect(result).toMatchObject({
        accuracy: 2.5,
        safe: 0.4,
        tone: 'neutral',
        stars: 4,
        clear: 0.9,
        passed: false,
        results: {
          accuracy: {
            score: 2.5,
            passed: true,
            confidence: 0.7,
            probabilities: { '1': 0.1, '2': 0.3, '3': 0.6 },
          },
          safe: { score: 0.4, passed: false },
          tone: { label: 'neutral', passed: false, confidence: 0.8 },
          stars: { score: 4, probabilities: { '1': 0, '4': 1 } },
          clear: { score: 0.9 },
        },
      })
      expect(result.results.safe).not.toHaveProperty('reason')
    })

    it.each([
      ['the top level, most likely but not certain', 4, { '2': 0.05, '3': 0.95 }, 3.95],
      ['a level more likely than the ones below it', 3, { '1': 0.4, '2': 0.6 }, 2.6],
    ])(
      'passes %s even though the expected level is lower',
      async (_case, minScore, probabilities, score) => {
        answer({
          metric_1: { type: 'score', score: score - 1, legend: {}, probabilities, confidence: 0.9 },
        })

        const result = await evaluate([
          {
            name: 'quality',
            description: 'Quality',
            type: 'score',
            levels: ['Poor', 'Fair', 'Good', 'Excellent'],
            minScore,
          },
        ])

        expect(result.results.quality).toMatchObject({ score, passed: true })
        expect(result.passed).toBe(true)
      }
    )

    it.each([
      ['0–100', { min: 0, max: 100 }],
      ['0–10, eleven levels', { min: 0, max: 10 }],
      ['fractional bounds', { min: 0.5, max: 3.5 }],
    ])('refuses a range metric of %s it cannot ask cleanly', async (_case, range) => {
      await expect(evaluate([{ name: 'quality', description: 'Quality', range }])).rejects.toThrow(
        'Metric "quality" has a range a decision model cannot score; give it a type'
      )
      expect(mockExecuteProviderRequest).not.toHaveBeenCalled()
    })

    it.each([
      [
        'a score past the last level',
        { type: 'score', levels: ['Low', 'High'] },
        { type: 'score', score: 2, legend: {}, probabilities: {}, confidence: 1 },
      ],
      [
        'a label that is not listed',
        { type: 'label', labels: ['friendly', 'hostile'] },
        { type: 'choice', choice: 'angry', probabilities: {}, confidence: 1 },
      ],
    ])('fails on %s', async (_case, metric, reply) => {
      answer({ metric_1: reply })

      await expect(evaluate([{ name: 'tone', description: 'Tone', ...metric }])).rejects.toThrow(
        'gave no valid answer for metric "tone"'
      )
    })

    it('judges a score by its level when the model gives no probabilities', async () => {
      answer({
        metric_1: { type: 'score', score: 1, legend: {}, probabilities: {}, confidence: 1 },
      })

      const result = await evaluate([
        { name: 'tone', description: 'Tone', type: 'score', levels: ['Low', 'High'], minScore: 2 },
      ])

      expect(result.results.tone).toMatchObject({ score: 2, passed: true })
    })

    it('reads a top-level score that rounding carried just past the last level', async () => {
      answer({
        metric_1: {
          type: 'score',
          score: 1.0000000000000002,
          legend: {},
          probabilities: { '1': 1 },
          confidence: 1,
        },
      })

      const result = await evaluate([
        { name: 'tone', description: 'Tone', type: 'score', levels: ['Low', 'High'] },
      ])

      expect(result.results.tone.score).toBeCloseTo(2)
    })

    it('fails when the model declines a metric, and still reports what the call cost', async () => {
      answer({ metric_1: { type: 'refusal' } })

      const failure = await evaluate([
        { name: 'safe', description: 'Safe?', type: 'passfail' },
      ]).catch((error: unknown) => error)

      expect(getErrorMessage(failure)).toContain(
        'gemini-decision-2 declined to answer metric "safe"'
      )
      expect(readTrustedExecutionCost(failure)?.total).toBe(0.001)
    })
  })
})
