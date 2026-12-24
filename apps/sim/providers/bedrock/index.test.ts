import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import {
  providersConversationHistoryMock,
  providersConversationHistoryMockFns,
} from '@sim/testing/mocks/providers-conversation-history.mock'
import {
  providersModelsMock,
  providersModelsMockFns,
} from '@sim/testing/mocks/providers-models.mock'
import { providersUtilsMock, providersUtilsMockFns } from '@sim/testing/mocks/providers-utils.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mockSend = vi.fn()
const capturedRequestHistories = vi.hoisted(() => [] as unknown[])

const mockGetAwsCredentials = vi.hoisted(() => vi.fn(() => 'deployment-credential-chain'))

vi.mock('@/providers/conversation-history', () => providersConversationHistoryMock)

vi.mock('@/lib/core/config/aws', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/aws')>()),
  getAwsCredentials: mockGetAwsCredentials,
}))

vi.mock('@aws-sdk/client-bedrock-runtime', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@aws-sdk/client-bedrock-runtime')>()),
  BedrockRuntimeClient: vi.fn().mockImplementation(
    class {
      send = mockSend
    }
  ),
  ConverseCommand: vi.fn(),
  ConverseStreamCommand: vi.fn(),
}))

vi.mock('@/providers/bedrock/utils', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/providers/bedrock/utils')>()),
  getBedrockInferenceProfileId: vi
    .fn()
    .mockReturnValue('us.anthropic.claude-3-5-sonnet-20241022-v2:0'),
  checkForForcedToolUsage: vi.fn(),
  createReadableStreamFromBedrockStream: vi.fn(),
  generateToolUseId: vi.fn().mockReturnValue('tool-1'),
}))

vi.mock('@/providers/models', () => providersModelsMock)

vi.mock('@/providers/utils', () => providersUtilsMock)

vi.mock('@/tools', () => toolsMock)

import { BedrockRuntimeClient, ConverseCommand } from '@aws-sdk/client-bedrock-runtime'
import type { StreamingExecution } from '@/executor/types'
import { bedrockProvider } from '@/providers/bedrock/index'
import { clearProviderClientCacheForTests } from '@/providers/client-cache'
import { getModelCapabilities, isKnownModelId } from '@/providers/models'
import type { ProviderResponse } from '@/providers/types'
import { prepareToolsWithUsageControl } from '@/providers/utils'

providersModelsMockFns.mockGetModelCapabilities.mockReturnValue({ temperature: { min: 0, max: 1 } })
providersModelsMockFns.mockIsKnownModelId.mockReturnValue(true)
providersConversationHistoryMockFns.mockCaptureProviderConversationStep.mockImplementation(
  (
    _request: unknown,
    _protocol: unknown,
    _message: unknown,
    _usage: unknown,
    options?: { requestHistory?: readonly unknown[] }
  ) => {
    capturedRequestHistories.push(structuredClone(options?.requestHistory))
    return Promise.resolve()
  }
)

providersUtilsMockFns.mockCalculateCost.mockReturnValue({
  input: 0,
  output: 0,
  total: 0,
  pricing: null,
})
providersUtilsMockFns.mockPrepareToolsWithUsageControl.mockReturnValue({
  tools: [],
  toolChoice: 'auto',
  forcedTools: [],
  hasFilteredTools: false,
})

toolsMockFns.mockExecuteTool.mockResolvedValue({ success: true, output: false })

describe('bedrockProvider credential handling', () => {
  beforeEach(() => {
    setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })
    capturedRequestHistories.length = 0
    clearProviderClientCacheForTests()
    mockGetAwsCredentials.mockClear()
    mockSend.mockResolvedValue({
      output: { message: { content: [{ text: 'response' }] } },
      usage: { inputTokens: 10, outputTokens: 5 },
    })
  })

  afterEach(resetEnvFlagsMock)

  const baseRequest = {
    model: 'us.anthropic.claude-3-5-sonnet-20241022-v2:0',
    systemPrompt: 'You are helpful.',
    messages: [{ role: 'user' as const, content: 'Hello' }],
  }

  it('preserves system-only instructions while supplying the required user message', async () => {
    await bedrockProvider.executeRequest({
      ...baseRequest,
      messages: [{ role: 'system', content: 'Answer in French.' }],
    })
    expect(ConverseCommand).toHaveBeenCalledWith(
      expect.objectContaining({
        system: [{ text: 'You are helpful.' }, { text: 'Answer in French.' }],
        messages: [{ role: 'user', content: [{ text: 'Hello' }] }],
      })
    )
  })

  it('rejects an orphan tool result before sending a memory-disabled request', async () => {
    await expect(
      bedrockProvider.executeRequest({
        ...baseRequest,
        messages: [{ role: 'tool', tool_call_id: 'orphan', content: 'result' }],
      })
    ).rejects.toThrow('no matching unresolved assistant tool call')
    expect(mockSend).not.toHaveBeenCalled()
  })

  it('throws when only bedrockAccessKeyId is provided', async () => {
    await expect(
      bedrockProvider.executeRequest({
        ...baseRequest,
        bedrockAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      })
    ).rejects.toThrow('Both bedrockAccessKeyId and bedrockSecretKey must be provided together')
  })

  it('throws when only bedrockSecretKey is provided', async () => {
    await expect(
      bedrockProvider.executeRequest({
        ...baseRequest,
        bedrockSecretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      })
    ).rejects.toThrow('Both bedrockAccessKeyId and bedrockSecretKey must be provided together')
  })

  it('creates client with explicit credentials when both are provided', async () => {
    await bedrockProvider.executeRequest({
      ...baseRequest,
      bedrockAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      bedrockSecretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    })

    expect(BedrockRuntimeClient).toHaveBeenCalledWith({
      region: 'us-east-1',
      credentials: {
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      },
    })
  })

  it('calls Bedrock in AWS_BEDROCK_REGION when the block names no region', async () => {
    setEnv({ AWS_REGION: 'eu-west-1', AWS_BEDROCK_REGION: 'us-gov-west-1' })
    try {
      await bedrockProvider.executeRequest(baseRequest)
      expect(BedrockRuntimeClient).toHaveBeenLastCalledWith(
        expect.objectContaining({ region: 'us-gov-west-1' })
      )

      await bedrockProvider.executeRequest({ ...baseRequest, bedrockRegion: 'us-gov-east-1' })
      expect(BedrockRuntimeClient).toHaveBeenLastCalledWith(
        expect.objectContaining({ region: 'us-gov-east-1' })
      )
    } finally {
      resetEnvMock()
    }
  })

  it('signs a call with no keys or saved credential with the deployment credentials once lent', async () => {
    await bedrockProvider.executeRequest(baseRequest)

    expect(mockGetAwsCredentials).toHaveBeenCalled()
    expect(BedrockRuntimeClient).toHaveBeenLastCalledWith(
      expect.objectContaining({ credentials: 'deployment-credential-chain' })
    )
  })

  it('refuses a call with no keys or saved credential on a self-hosted deployment that does not lend its AWS credentials', async () => {
    setEnvFlags({ isHosted: false, isBedrockDeploymentCredentialsEnabled: false })

    await expect(bedrockProvider.executeRequest(baseRequest)).rejects.toThrow(
      'This deployment does not lend its AWS credentials to Bedrock calls'
    )
    expect(mockGetAwsCredentials).not.toHaveBeenCalled()
    expect(mockSend).not.toHaveBeenCalled()

    await bedrockProvider.executeRequest({
      ...baseRequest,
      bedrockAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      bedrockSecretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    })
    expect(BedrockRuntimeClient).toHaveBeenLastCalledWith(
      expect.objectContaining({
        credentials: expect.objectContaining({ accessKeyId: 'AKIAIOSFODNN7EXAMPLE' }),
      })
    )
  })

  it('keeps the AWS error as the cause of the provider error, so callers can tell a credential failure', async () => {
    const awsError = Object.assign(new Error('Could not load credentials from any providers'), {
      name: 'CredentialsProviderError',
    })
    mockSend.mockRejectedValueOnce(awsError)

    const failure = await bedrockProvider.executeRequest(baseRequest).catch((error) => error)

    expect(failure).toBeInstanceOf(Error)
    expect(failure.name).toBe('ProviderError')
    expect(failure.cause).toBe(awsError)
  })

  /** On hosted Sim the deployment's AWS account is Sim's, so Bedrock never falls back to it. */
  it('refuses a call with no keys or saved credential on hosted Sim, and keeps keyed calls working', async () => {
    setEnvFlags({ isHosted: true })
    try {
      await expect(bedrockProvider.executeRequest(baseRequest)).rejects.toThrow(
        'AWS Bedrock needs your AWS access keys or a saved AWS credential'
      )
      expect(mockGetAwsCredentials).not.toHaveBeenCalled()

      await bedrockProvider.executeRequest({
        ...baseRequest,
        bedrockAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        bedrockSecretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      })
      expect(BedrockRuntimeClient).toHaveBeenLastCalledWith(
        expect.objectContaining({
          credentials: expect.objectContaining({ accessKeyId: 'AKIAIOSFODNN7EXAMPLE' }),
        })
      )
    } finally {
      resetEnvFlagsMock()
    }
  })

  it("signs only with a saved credential's session, never the deployment's own credentials", async () => {
    await bedrockProvider.executeRequest({
      ...baseRequest,
      bedrockSession: {
        credentialId: 'cred-1',
        accessKeyId: 'ASIASESSIONKEY000001',
        secretAccessKey: 'session-secret',
        sessionToken: 'session-token',
      },
    })

    expect(BedrockRuntimeClient).toHaveBeenLastCalledWith({
      region: 'us-east-1',
      credentials: {
        accessKeyId: 'ASIASESSIONKEY000001',
        secretAccessKey: 'session-secret',
        sessionToken: 'session-token',
      },
    })
    expect(mockGetAwsCredentials).not.toHaveBeenCalled()
  })

  it('prefers a saved credential over inline keys left on the request', async () => {
    await bedrockProvider.executeRequest({
      ...baseRequest,
      bedrockAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      bedrockSession: {
        credentialId: 'cred-1',
        accessKeyId: 'AKIASAVEDKEY00000001',
        secretAccessKey: 'saved-secret',
      },
    })

    expect(BedrockRuntimeClient).toHaveBeenLastCalledWith({
      region: 'us-east-1',
      credentials: { accessKeyId: 'AKIASAVEDKEY00000001', secretAccessKey: 'saved-secret' },
    })
    expect(mockGetAwsCredentials).not.toHaveBeenCalled()
  })

  it("keeps other clients warm while a role credential's STS sessions come and go", async () => {
    const inlineKeys = {
      bedrockAccessKeyId: 'AKIAIOSFODNN7EXAMPLE',
      bedrockSecretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    }
    await bedrockProvider.executeRequest({ ...baseRequest, ...inlineKeys })
    vi.mocked(BedrockRuntimeClient).mockClear()

    for (let call = 0; call < 1_000; call++) {
      await bedrockProvider.executeRequest({
        ...baseRequest,
        bedrockSession: {
          credentialId: 'cred-role',
          accessKeyId: `ASIASESSIONKEY${call}`,
          secretAccessKey: `session-secret-${call}`,
          sessionToken: `session-token-${call}`,
        },
      })
    }
    vi.mocked(BedrockRuntimeClient).mockClear()

    await bedrockProvider.executeRequest({ ...baseRequest, ...inlineKeys })
    expect(BedrockRuntimeClient).not.toHaveBeenCalled()
  })

  it('builds a new client when a long-lived saved key pair is corrected', async () => {
    const session = {
      credentialId: 'cred-1',
      accessKeyId: 'AKIASAVEDKEY00000001',
      secretAccessKey: 'mistyped-secret',
    }
    vi.mocked(BedrockRuntimeClient).mockClear()

    await bedrockProvider.executeRequest({ ...baseRequest, bedrockSession: session })
    await bedrockProvider.executeRequest({
      ...baseRequest,
      bedrockSession: { ...session, secretAccessKey: 'corrected-secret' },
    })

    expect(BedrockRuntimeClient).toHaveBeenCalledTimes(2)
    expect(BedrockRuntimeClient).toHaveBeenLastCalledWith(
      expect.objectContaining({
        credentials: { accessKeyId: 'AKIASAVEDKEY00000001', secretAccessKey: 'corrected-secret' },
      })
    )
  })

  it('omits temperature for catalog models that do not support it', async () => {
    vi.mocked(getModelCapabilities).mockReturnValueOnce({ maxOutputTokens: 128000 })
    await bedrockProvider.executeRequest({
      ...baseRequest,
      model: 'bedrock/anthropic.claude-opus-5',
      temperature: 0.7,
    })
    expect(ConverseCommand).toHaveBeenCalledWith(expect.objectContaining({ inferenceConfig: {} }))
  })

  it('uses schema instructions and automatic tools when Converse cannot force a named tool', async () => {
    vi.mocked(getModelCapabilities).mockReturnValueOnce({ forcedToolUse: false })
    vi.mocked(prepareToolsWithUsageControl).mockReturnValueOnce({
      tools: [
        {
          name: 'lookup',
          description: 'Lookup',
          input_schema: { type: 'object', properties: {}, required: [] },
        },
      ],
      toolChoice: { type: 'tool', name: 'lookup' },
      forcedTools: ['lookup'],
      hasFilteredTools: false,
    })
    const schema = {
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
    }
    await bedrockProvider.executeRequest({
      ...baseRequest,
      model: 'bedrock/openai.gpt-6.1-sol',
      responseFormat: { name: 'answer', schema },
      tools: [
        {
          id: 'lookup',
          name: 'lookup',
          description: 'Lookup',
          params: {},
          parameters: { type: 'object', properties: {}, required: [] },
          usageControl: 'force',
        },
      ],
    })
    const payload = vi.mocked(ConverseCommand).mock.calls.at(-1)?.[0]
    expect(payload?.toolConfig?.toolChoice).toEqual({ auto: {} })
    expect(payload?.toolConfig?.tools?.map((tool) => tool.toolSpec?.name)).toEqual(['lookup'])
    expect(payload?.system?.map((block) => block.text).join('\n')).toContain(JSON.stringify(schema))
    expect(payload?.system?.[0]).toEqual({ text: 'You are helpful.' })
  })

  it('preserves explicit temperature for a custom model without catalog capabilities', async () => {
    vi.mocked(isKnownModelId).mockReturnValueOnce(false)
    await bedrockProvider.executeRequest({
      ...baseRequest,
      model: 'bedrock/MyCustomProfile',
      temperature: 0.2,
    })
    expect(ConverseCommand).toHaveBeenCalledWith(
      expect.objectContaining({ inferenceConfig: { temperature: 0.2 } })
    )
  })

  it('uses the live loop for streaming tool requests without a caller flag', async () => {
    vi.mocked(prepareToolsWithUsageControl).mockReturnValueOnce({
      tools: [
        {
          name: 'lookup',
          description: 'Lookup',
          input_schema: { type: 'object', properties: {}, required: [] },
        },
      ],
      toolChoice: 'auto',
      forcedTools: [],
      hasFilteredTools: false,
    })
    mockSend
      .mockResolvedValueOnce({
        stream: (async function* () {
          yield {
            contentBlockStart: {
              contentBlockIndex: 0,
              start: {
                toolUse: {
                  toolUseId: 'tool-1',
                  name: 'lookup',
                },
              },
            },
          }
          yield {
            contentBlockDelta: {
              contentBlockIndex: 0,
              delta: { toolUse: { input: '{}' } },
            },
          }
          yield { metadata: { usage: { inputTokens: 1, outputTokens: 1 } } }
          yield { messageStop: { stopReason: 'tool_use' } }
        })(),
      })
      .mockResolvedValueOnce({
        stream: (async function* () {
          yield {
            contentBlockDelta: {
              contentBlockIndex: 0,
              delta: { text: 'settled answer' },
            },
          }
          yield { metadata: { usage: { inputTokens: 2, outputTokens: 2 } } }
          yield { messageStop: { stopReason: 'end_turn' } }
        })(),
      })

    const result = (await bedrockProvider.executeRequest({
      ...baseRequest,
      stream: true,
      tools: [
        {
          id: 'lookup',
          name: 'lookup',
          description: 'Lookup',
          params: {},
          parameters: { type: 'object', properties: {}, required: [] },
        },
      ],
    })) as StreamingExecution

    const reader = result.stream.getReader()
    while (!(await reader.read()).done) {}

    expect(mockSend).toHaveBeenCalledTimes(2)
    expect(capturedRequestHistories[0]).toEqual([{ role: 'user', content: [{ text: 'Hello' }] }])
    expect(capturedRequestHistories[1]).toHaveLength(3)
    expect(result.execution.output.content).toBe('settled answer')
    expect(result.execution.output.providerTiming?.iterations).toBe(2)
    expect(
      result.execution.output.providerTiming?.timeSegments?.filter(
        (segment) => segment.type === 'model'
      )
    ).toHaveLength(2)
  })

  it('keeps the explicit structured-output extraction call before settled projection', async () => {
    vi.mocked(prepareToolsWithUsageControl).mockReturnValueOnce({
      tools: [
        {
          name: 'lookup',
          description: 'Lookup',
          input_schema: { type: 'object', properties: {}, required: [] },
        },
      ],
      toolChoice: 'auto',
      forcedTools: [],
      hasFilteredTools: false,
    })
    mockSend
      .mockResolvedValueOnce({
        output: {
          message: {
            content: [
              {
                toolUse: {
                  toolUseId: 'tool-1',
                  name: 'lookup',
                  input: {},
                },
              },
            ],
          },
        },
        stopReason: 'tool_use',
        usage: { inputTokens: 1, outputTokens: 1 },
      })
      .mockResolvedValueOnce({
        output: { message: { content: [{ text: 'unformatted answer' }] } },
        stopReason: 'end_turn',
        usage: { inputTokens: 2, outputTokens: 2 },
      })
      .mockResolvedValueOnce({
        output: {
          message: {
            content: [
              {
                toolUse: {
                  toolUseId: 'structured-1',
                  name: 'structured_output',
                  input: { answer: 'formatted' },
                },
              },
            ],
          },
        },
        stopReason: 'tool_use',
        usage: { inputTokens: 3, outputTokens: 3 },
      })

    const result = (await bedrockProvider.executeRequest({
      ...baseRequest,
      stream: true,
      tools: [
        {
          id: 'lookup',
          name: 'lookup',
          description: 'Lookup',
          params: {},
          parameters: { type: 'object', properties: {}, required: [] },
        },
      ],
      responseFormat: {
        name: 'answer',
        schema: {
          type: 'object',
          properties: { answer: { type: 'string' } },
          required: ['answer'],
        },
      },
    })) as StreamingExecution

    expect(mockSend).toHaveBeenCalledTimes(3)
    expect(capturedRequestHistories[0]).toEqual([{ role: 'user', content: [{ text: 'Hello' }] }])
    expect(capturedRequestHistories[1]).toHaveLength(3)
    expect(result.execution.output.providerTiming?.iterations).toBe(3)
    expect(
      result.execution.output.providerTiming?.timeSegments?.filter(
        (segment) => segment.type === 'model'
      )
    ).toHaveLength(3)
    expect(vi.mocked(ConverseCommand).mock.calls[2][0]).toMatchObject({
      toolConfig: {
        tools: [
          {
            toolSpec: {
              name: 'structured_output',
            },
          },
        ],
        toolChoice: { tool: { name: 'structured_output' } },
      },
    })

    const reader = result.stream.getReader()
    await expect(reader.read()).resolves.toEqual({
      done: false,
      value: {
        type: 'text_delta',
        text: '{\n  "answer": "formatted"\n}',
        turn: 'final',
      },
    })
  })
})

describe('bedrockProvider Claude prompt caching and thinking', () => {
  const lookupTool = {
    id: 'lookup',
    name: 'lookup',
    description: 'Lookup',
    params: {},
    parameters: { type: 'object', properties: {}, required: [] },
  }
  const preparedLookup = {
    tools: [
      {
        name: 'lookup',
        description: 'Lookup',
        input_schema: { type: 'object', properties: {}, required: [] },
      },
    ],
    toolChoice: 'auto' as const,
    forcedTools: [],
    hasFilteredTools: false,
  }
  const budgetThinking = { levels: ['low', 'medium', 'high'], streamed: 'summary' }
  const adaptiveThinking = {
    levels: ['low', 'medium', 'high', 'xhigh', 'max'],
    streamed: 'summary',
  }

  const lastPayload = () => vi.mocked(ConverseCommand).mock.calls.at(-1)?.[0]

  beforeEach(() => {
    /** These requests carry no keys; the deployment lends its AWS credentials to them. */
    setEnvFlags({ isBedrockDeploymentCredentialsEnabled: true })
    vi.mocked(ConverseCommand).mockClear()
    mockSend.mockReset()
    mockSend.mockResolvedValue({
      output: { message: { content: [{ text: 'response' }] } },
      stopReason: 'end_turn',
      usage: { inputTokens: 10, outputTokens: 5 },
    })
    providersModelsMockFns.mockGetThinkingCapability.mockImplementation(() => null)
    providersModelsMockFns.mockGetMaxOutputTokensForModel.mockImplementation(() => 64000)
  })

  afterEach(resetEnvFlagsMock)

  it('places cache points after the system prompt and tools for a Claude model that supports caching', async () => {
    vi.mocked(getModelCapabilities).mockReturnValueOnce({
      promptCaching: { minimumCacheableTokens: 512 },
    })
    vi.mocked(prepareToolsWithUsageControl).mockReturnValueOnce(preparedLookup)

    await bedrockProvider.executeRequest({
      model: 'bedrock/anthropic.claude-sonnet-5-5',
      systemPrompt: 'You are helpful.',
      messages: [{ role: 'user', content: 'Hello' }],
      promptCaching: true,
      tools: [lookupTool],
    })

    const payload = lastPayload()
    expect(payload?.system).toEqual([
      { text: 'You are helpful.' },
      { cachePoint: { type: 'default' } },
    ])
    expect(payload?.toolConfig?.tools).toEqual([
      expect.objectContaining({ toolSpec: expect.objectContaining({ name: 'lookup' }) }),
      { cachePoint: { type: 'default' } },
    ])
    expect(payload?.messages).toEqual([{ role: 'user', content: [{ text: 'Hello' }] }])
  })

  it('sends no cache points when the model declares no caching or the caller did not opt in', async () => {
    vi.mocked(getModelCapabilities).mockReturnValueOnce({ maxOutputTokens: 64000 })
    await bedrockProvider.executeRequest({
      model: 'bedrock/anthropic.claude-opus-4-1-20250805-v1:0',
      systemPrompt: 'You are helpful.',
      messages: [{ role: 'user', content: 'Hello' }],
      promptCaching: true,
    })
    expect(lastPayload()?.system).toEqual([{ text: 'You are helpful.' }])

    vi.mocked(getModelCapabilities).mockReturnValueOnce({
      promptCaching: { minimumCacheableTokens: 512 },
    })
    await bedrockProvider.executeRequest({
      model: 'bedrock/anthropic.claude-sonnet-5-5',
      systemPrompt: 'You are helpful.',
      messages: [{ role: 'user', content: 'Hello' }],
    })
    expect(lastPayload()?.system).toEqual([{ text: 'You are helpful.' }])
  })

  it('reports cache reads and writes from a Converse response in block tokens', async () => {
    mockSend.mockResolvedValueOnce({
      output: { message: { content: [{ text: 'response' }] } },
      stopReason: 'end_turn',
      usage: {
        inputTokens: 10,
        outputTokens: 5,
        cacheReadInputTokens: 300,
        cacheWriteInputTokens: 40,
      },
    })

    const result = (await bedrockProvider.executeRequest({
      model: 'bedrock/anthropic.claude-sonnet-5-5',
      messages: [{ role: 'user', content: 'Hello' }],
    })) as ProviderResponse

    expect(result.tokens).toEqual({
      input: 10,
      output: 5,
      total: 355,
      cacheRead: 300,
      cacheWrite: 40,
    })
  })

  it('sends a budget within max tokens and drops temperature for extended thinking', async () => {
    providersModelsMockFns.mockGetThinkingCapability.mockImplementation(() => budgetThinking)

    await bedrockProvider.executeRequest({
      model: 'bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0',
      messages: [{ role: 'user', content: 'Hello' }],
      temperature: 0.4,
      maxTokens: 1000,
      thinkingLevel: 'medium',
    })

    expect(lastPayload()).toMatchObject({
      additionalModelRequestFields: { thinking: { type: 'enabled', budget_tokens: 8192 } },
      inferenceConfig: { maxTokens: 12288 },
    })
    expect(lastPayload()?.inferenceConfig).not.toHaveProperty('temperature')
  })

  it('sends adaptive thinking with effort and summarized display on agent-events runs', async () => {
    providersModelsMockFns.mockGetThinkingCapability.mockImplementation(() => adaptiveThinking)

    await bedrockProvider.executeRequest({
      model: 'bedrock/anthropic.claude-opus-5-5',
      messages: [{ role: 'user', content: 'Hello' }],
      thinkingLevel: 'high',
      agentEvents: true,
    })

    expect(lastPayload()?.additionalModelRequestFields).toEqual({
      thinking: { type: 'adaptive', display: 'summarized' },
      output_config: { effort: 'high' },
    })
    expect(lastPayload()?.inferenceConfig).toEqual({ maxTokens: 64000 })
  })

  it('relaxes a forced tool to auto while thinking is on', async () => {
    providersModelsMockFns.mockGetThinkingCapability.mockImplementation(() => adaptiveThinking)
    vi.mocked(prepareToolsWithUsageControl).mockReturnValueOnce({
      ...preparedLookup,
      toolChoice: { type: 'tool', name: 'lookup' },
      forcedTools: ['lookup'],
    })

    await bedrockProvider.executeRequest({
      model: 'bedrock/anthropic.claude-opus-4-8',
      messages: [{ role: 'user', content: 'Hello' }],
      thinkingLevel: 'high',
      tools: [{ ...lookupTool, usageControl: 'force' }],
    })

    expect(lastPayload()?.toolConfig?.toolChoice).toEqual({ auto: {} })
  })

  it('surfaces signed reasoning in the trace and replays it on the next tool turn', async () => {
    providersModelsMockFns.mockGetThinkingCapability.mockImplementation(() => adaptiveThinking)
    vi.mocked(prepareToolsWithUsageControl).mockReturnValueOnce(preparedLookup)
    const reasoning = {
      reasoningContent: { reasoningText: { text: 'Look it up first.', signature: 'sig-1' } },
    }
    mockSend
      .mockResolvedValueOnce({
        output: {
          message: {
            content: [reasoning, { toolUse: { toolUseId: 'tool-1', name: 'lookup', input: {} } }],
          },
        },
        stopReason: 'tool_use',
        usage: { inputTokens: 1, outputTokens: 1 },
      })
      .mockResolvedValueOnce({
        output: { message: { content: [{ text: 'found it' }] } },
        stopReason: 'end_turn',
        usage: { inputTokens: 2, outputTokens: 2 },
      })

    const result = (await bedrockProvider.executeRequest({
      model: 'bedrock/anthropic.claude-opus-5-5',
      messages: [{ role: 'user', content: 'Hello' }],
      thinkingLevel: 'high',
      tools: [lookupTool],
    })) as ProviderResponse

    expect(result.content).toBe('found it')
    expect(vi.mocked(ConverseCommand).mock.calls[1][0].messages?.[1]).toEqual({
      role: 'assistant',
      content: [reasoning, { toolUse: { toolUseId: 'tool-1', name: 'lookup', input: {} } }],
    })
    expect(vi.mocked(ConverseCommand).mock.calls[1][0].additionalModelRequestFields).toEqual({
      thinking: { type: 'adaptive' },
      output_config: { effort: 'high' },
    })
    expect(result.timing?.timeSegments?.[0]?.thinkingContent).toBe('Look it up first.')
  })

  it('never sends native structured output together with a thinking effort', async () => {
    providersModelsMockFns.mockGetThinkingCapability.mockImplementation(() => adaptiveThinking)
    providersModelsMockFns.mockSupportsNativeStructuredOutputs.mockImplementation(() => true)
    const schema = {
      type: 'object',
      properties: { answer: { type: 'string' } },
      required: ['answer'],
    }
    const structuredRequest = {
      model: 'bedrock/anthropic.claude-opus-5-5',
      messages: [{ role: 'user' as const, content: 'Hello' }],
      responseFormat: { name: 'answer', schema },
    }
    try {
      await bedrockProvider.executeRequest(structuredRequest)
      expect(lastPayload()?.outputConfig).toBeDefined()

      vi.mocked(ConverseCommand).mockClear()
      await bedrockProvider.executeRequest({ ...structuredRequest, thinkingLevel: 'high' })

      const payloads = vi.mocked(ConverseCommand).mock.calls.map(([payload]) => payload)
      expect(payloads.length).toBeGreaterThan(0)
      for (const payload of payloads) {
        expect(payload.outputConfig).toBeUndefined()
        expect(payload.additionalModelRequestFields).toMatchObject({
          output_config: { effort: 'high' },
        })
      }
      expect(
        lastPayload()
          ?.system?.map((block) => block.text)
          .join('\n')
      ).toContain(JSON.stringify(schema))
    } finally {
      providersModelsMockFns.mockSupportsNativeStructuredOutputs.mockImplementation(() => false)
    }
  })

  it('ends on the forced structured_output call instead of running it as a tool', async () => {
    providersModelsMockFns.mockGetThinkingCapability.mockImplementation(() => ({
      ...adaptiveThinking,
      forcedToolUse: true,
    }))
    providersModelsMockFns.mockSupportsNativeStructuredOutputs.mockImplementation(() => true)
    mockSend.mockResolvedValueOnce({
      output: {
        message: {
          content: [
            { text: 'Here is the answer.' },
            {
              toolUse: {
                toolUseId: 'structured-1',
                name: 'structured_output',
                input: { answer: 'formatted' },
              },
            },
          ],
        },
      },
      stopReason: 'tool_use',
      usage: { inputTokens: 3, outputTokens: 3 },
    })
    try {
      const result = (await bedrockProvider.executeRequest({
        model: 'bedrock/anthropic.claude-haiku-5-5',
        messages: [{ role: 'user', content: 'Hello' }],
        thinkingLevel: 'high',
        responseFormat: {
          name: 'answer',
          schema: {
            type: 'object',
            properties: { answer: { type: 'string' } },
            required: ['answer'],
          },
        },
      })) as ProviderResponse

      expect(mockSend).toHaveBeenCalledTimes(1)
      expect(lastPayload()?.toolConfig?.toolChoice).toEqual({ tool: { name: 'structured_output' } })
      expect(result.content).toBe('{\n  "answer": "formatted"\n}')
      expect(result.toolCalls).toBeUndefined()
    } finally {
      providersModelsMockFns.mockSupportsNativeStructuredOutputs.mockImplementation(() => false)
    }
  })

  it('caches the system prompt but not a lone structured_output tool', async () => {
    vi.mocked(getModelCapabilities).mockReturnValueOnce({
      promptCaching: { minimumCacheableTokens: 512 },
    })
    mockSend.mockResolvedValueOnce({
      output: {
        message: {
          content: [
            {
              toolUse: {
                toolUseId: 'structured-1',
                name: 'structured_output',
                input: { answer: 'formatted' },
              },
            },
          ],
        },
      },
      stopReason: 'tool_use',
      usage: { inputTokens: 3, outputTokens: 3 },
    })

    await bedrockProvider.executeRequest({
      model: 'bedrock/anthropic.claude-sonnet-5-5',
      systemPrompt: 'You are helpful.',
      messages: [{ role: 'user', content: 'Hello' }],
      promptCaching: true,
      responseFormat: {
        name: 'answer',
        schema: { type: 'object', properties: { answer: { type: 'string' } } },
      },
    })

    const payload = lastPayload()
    expect(payload?.system).toEqual([
      { text: 'You are helpful.' },
      { cachePoint: { type: 'default' } },
    ])
    expect(payload?.toolConfig?.tools).toEqual([
      expect.objectContaining({ toolSpec: expect.objectContaining({ name: 'structured_output' }) }),
    ])
  })

  it('runs a Claude block with no saved thinking level exactly as before', async () => {
    providersModelsMockFns.mockGetThinkingCapability.mockImplementation(() => ({
      ...adaptiveThinking,
      default: 'medium',
    }))

    for (const thinkingLevel of [undefined, '']) {
      await bedrockProvider.executeRequest({
        model: 'bedrock/anthropic.claude-sonnet-4-6',
        messages: [{ role: 'user', content: 'Hello' }],
        temperature: 0.4,
        thinkingLevel,
      })
      const payload = lastPayload()
      expect(payload).not.toHaveProperty('additionalModelRequestFields')
      expect(payload?.inferenceConfig).toEqual({ temperature: 0.4 })
    }
  })

  it('leaves a non-Claude model request unchanged when thinking and caching are asked for', async () => {
    providersModelsMockFns.mockGetThinkingCapability.mockImplementation(() => adaptiveThinking)
    vi.mocked(getModelCapabilities).mockReturnValueOnce({
      temperature: { min: 0, max: 1 },
      promptCaching: { minimumCacheableTokens: 1024 },
    })

    await bedrockProvider.executeRequest({
      model: 'bedrock/openai.gpt-6.1-sol',
      systemPrompt: 'You are helpful.',
      messages: [{ role: 'user', content: 'Hello' }],
      temperature: 0.3,
      thinkingLevel: 'high',
      promptCaching: true,
    })

    const payload = lastPayload()
    expect(payload).not.toHaveProperty('additionalModelRequestFields')
    expect(payload?.inferenceConfig).toEqual({ temperature: 0.3 })
    expect(payload?.system).toEqual([{ text: 'You are helpful.' }])
  })
})
