import { BedrockRuntimeClient, type ConverseStreamCommand } from '@aws-sdk/client-bedrock-runtime'
import { createLogger } from '@sim/logger'
import { collectStream } from '@sim/testing/helpers/async'
import { providersUtilsMock, providersUtilsMockFns } from '@sim/testing/mocks/providers-utils.mock'
import { toolsMock, toolsMockFns } from '@sim/testing/mocks/tools.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createBedrockStreamingToolLoopStream } from '@/providers/bedrock/streaming-tool-loop'
import type { AgentStreamEvent } from '@/providers/stream-events'
import type { ProviderRequest } from '@/providers/types'

const mockExecuteTool = toolsMockFns.mockExecuteTool
providersUtilsMockFns.mockPrepareToolExecution.mockReturnValue({
  toolParams: { url: 'https://example.com' },
  executionParams: { url: 'https://example.com' },
})
providersUtilsMockFns.mockCalculateCost.mockImplementation(() => ({
  input: 0.01,
  output: 0.02,
  total: 0.03,
  pricing: { input: 1, output: 2, updatedAt: new Date().toISOString() },
}))

vi.mock('@/tools', () => toolsMock)

vi.mock('@/providers/utils', () => providersUtilsMock)

describe('createBedrockStreamingToolLoopStream', () => {
  beforeEach(() => {
    mockExecuteTool.mockResolvedValue({
      success: true,
      output: { ok: true },
    })
  })

  it('streams reasoning text and replays signed and redacted reasoning across tool turns', async () => {
    const turns = [
      (async function* () {
        yield {
          contentBlockDelta: {
            contentBlockIndex: 0,
            delta: { reasoningContent: { text: 'Check the endpoint.' } },
          },
        }
        yield {
          contentBlockDelta: {
            contentBlockIndex: 0,
            delta: { reasoningContent: { signature: 'signature-' } },
          },
        }
        yield {
          contentBlockDelta: {
            contentBlockIndex: 0,
            delta: { reasoningContent: { signature: 'value' } },
          },
        }
        yield {
          contentBlockDelta: { contentBlockIndex: 1, delta: { text: 'Checking now.' } },
        }
        yield {
          contentBlockDelta: {
            contentBlockIndex: 2,
            delta: { reasoningContent: { redactedContent: new Uint8Array([1, 2]) } },
          },
        }
        yield {
          contentBlockDelta: {
            contentBlockIndex: 2,
            delta: { reasoningContent: { redactedContent: new Uint8Array([3]) } },
          },
        }
        yield {
          contentBlockStart: {
            contentBlockIndex: 3,
            start: { toolUse: { toolUseId: 'tooluse_1', name: 'http_request' } },
          },
        }
        yield {
          contentBlockDelta: {
            contentBlockIndex: 3,
            delta: { toolUse: { input: '{"url":"https://example.com"}' } },
          },
        }
        yield {
          metadata: { usage: { inputTokens: 11, outputTokens: 4 } },
        }
        yield { messageStop: { stopReason: 'tool_use' } }
      })(),
      (async function* () {
        yield {
          contentBlockDelta: {
            contentBlockIndex: 0,
            delta: { text: 'Request completed.' },
          },
        }
        yield {
          metadata: { usage: { inputTokens: 22, outputTokens: 6 } },
        }
        yield { messageStop: { stopReason: 'end_turn' } }
      })(),
    ]

    let turnIdx = 0
    const client = {
      send: vi.fn(async (_command: ConverseStreamCommand) => ({ stream: turns[turnIdx++] })),
    }

    const onComplete = vi.fn()
    const stream = createBedrockStreamingToolLoopStream({
      client: client as any,
      modelId: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
      request: {
        model: 'bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0',
        tools: [
          {
            id: 'http_request',
            name: 'http_request',
            description: 'HTTP',
            parameters: { type: 'object', properties: {}, required: [] },
          },
        ],
      } as any,
      messages: [{ role: 'user', content: [{ text: 'call it' }] }],
      inferenceConfig: { temperature: 0.7 },
      bedrockTools: [
        {
          toolSpec: {
            name: 'http_request',
            description: 'HTTP',
            inputSchema: { json: { type: 'object', properties: {} } },
          },
        },
      ],
      toolChoice: { auto: {} },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any,
      timeSegments: [],
      onComplete,
    })

    const events = await collectStream(stream)

    expect(client.send.mock.calls[1][0].input.messages?.[1]).toEqual({
      role: 'assistant',
      content: [
        {
          reasoningContent: {
            reasoningText: { text: 'Check the endpoint.', signature: 'signature-value' },
          },
        },
        { text: 'Checking now.' },
        { reasoningContent: { redactedContent: new Uint8Array([1, 2, 3]) } },
        {
          toolUse: {
            toolUseId: 'tooluse_1',
            name: 'http_request',
            input: { url: 'https://example.com' },
          },
        },
      ],
    })

    expect(events.filter((e) => e.type === 'thinking_delta')).toEqual([
      { type: 'thinking_delta', text: 'Check the endpoint.' },
    ])
    expect(events.filter((e) => e.type === 'tool_call_start')).toEqual([
      { type: 'tool_call_start', id: 'tooluse_1', name: 'http_request' },
    ])
    expect(events.filter((e) => e.type === 'tool_call_end')).toEqual([
      { type: 'tool_call_end', id: 'tooluse_1', name: 'http_request', status: 'success' },
    ])
    // Text streams live as `pending`; the turn_end sequence classifies turns.
    expect(
      events
        .filter((e) => e.type === 'text_delta' && e.turn === 'pending')
        .map((e) => e.text)
        .join('')
    ).toBe('Checking now.Request completed.')
    expect(events.filter((e) => e.type === 'turn_end').map((e) => e.turn)).toEqual([
      'intermediate',
      'final',
    ])

    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'Request completed.',
        toolCalls: expect.objectContaining({ count: 1 }),
      })
    )
  })

  it('sends thinking on every turn and prices cache reads and writes at catalog rates', async () => {
    const turns = [
      (async function* () {
        yield {
          contentBlockStart: {
            contentBlockIndex: 0,
            start: { toolUse: { toolUseId: 'tooluse_1', name: 'http_request' } },
          },
        }
        yield {
          contentBlockDelta: { contentBlockIndex: 0, delta: { toolUse: { input: '{}' } } },
        }
        yield {
          metadata: {
            usage: { inputTokens: 100, outputTokens: 10, cacheWriteInputTokens: 2000 },
          },
        }
        yield { messageStop: { stopReason: 'tool_use' } }
      })(),
      (async function* () {
        yield { contentBlockDelta: { contentBlockIndex: 0, delta: { text: 'Done.' } } }
        yield {
          metadata: {
            usage: { inputTokens: 50, outputTokens: 20, cacheReadInputTokens: 2000 },
          },
        }
        yield { messageStop: { stopReason: 'end_turn' } }
      })(),
    ]
    let turnIdx = 0
    const client = new BedrockRuntimeClient({ region: 'us-east-1' })
    const send = vi
      .spyOn(client, 'send')
      .mockImplementation(async () => ({ stream: turns[turnIdx++] }))
    const request: ProviderRequest = {
      model: 'bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0',
      tools: [
        {
          id: 'http_request',
          description: 'HTTP',
          params: {},
          parameters: { type: 'object', properties: {}, required: [] },
        },
      ],
    }
    const thinking = { thinking: { type: 'enabled', budget_tokens: 2048 } }
    const onComplete = vi.fn()

    await collectStream(
      createBedrockStreamingToolLoopStream({
        client,
        modelId: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
        request,
        messages: [{ role: 'user', content: [{ text: 'call it' }] }],
        inferenceConfig: {},
        additionalModelRequestFields: thinking,
        bedrockTools: [
          {
            toolSpec: {
              name: 'http_request',
              description: 'HTTP',
              inputSchema: { json: { type: 'object', properties: {} } },
            },
          },
        ],
        toolChoice: { auto: {} },
        logger: createLogger('BedrockStreamingToolLoopTest'),
        timeSegments: [],
        onComplete,
      })
    )

    expect(send).toHaveBeenCalledTimes(2)
    for (const [command] of send.mock.calls) {
      expect(command.input).toMatchObject({ additionalModelRequestFields: thinking })
    }
    // Catalog rates for this model: input $3.30, cached input $0.33, output $16.50 per 1M tokens;
    // a 5-minute cache write costs 1.25x the input rate.
    const result = onComplete.mock.calls.at(-1)?.[0]
    expect(result.tokens).toEqual({
      input: 150,
      output: 30,
      total: 4180,
      cacheRead: 2000,
      cacheWrite: 2000,
    })
    expect(result.cost).toMatchObject({ input: 0.009405, output: 0.000495, total: 0.0099 })
  })

  it('fails an unexpected tool AbortError and reports completed usage', async () => {
    mockExecuteTool.mockRejectedValueOnce(
      new DOMException('tool aborted unexpectedly', 'AbortError')
    )
    const client = {
      send: vi.fn(async () => ({
        stream: (async function* () {
          yield {
            contentBlockStart: {
              contentBlockIndex: 0,
              start: { toolUse: { toolUseId: 'tooluse_1', name: 'http_request' } },
            },
          }
          yield {
            contentBlockDelta: {
              contentBlockIndex: 0,
              delta: { toolUse: { input: '{"url":"https://example.com"}' } },
            },
          }
          yield { metadata: { usage: { inputTokens: 11, outputTokens: 4 } } }
          yield { messageStop: { stopReason: 'tool_use' } }
        })(),
      })),
    }
    const onComplete = vi.fn()
    const stream = createBedrockStreamingToolLoopStream({
      client: client as any,
      modelId: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
      request: {
        model: 'bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0',
        tools: [
          {
            id: 'http_request',
            name: 'http_request',
            description: 'HTTP',
            parameters: { type: 'object', properties: {}, required: [] },
          },
        ],
      } as any,
      messages: [{ role: 'user', content: [{ text: 'call it' }] }],
      inferenceConfig: { temperature: 0.7 },
      bedrockTools: [
        {
          toolSpec: {
            name: 'http_request',
            description: 'HTTP',
            inputSchema: { json: { type: 'object', properties: {} } },
          },
        },
      ],
      toolChoice: { auto: {} },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any,
      timeSegments: [],
      onComplete,
    })

    await expect(collectStream(stream)).rejects.toMatchObject({ name: 'AbortError' })
    expect(onComplete).toHaveBeenLastCalledWith(
      expect.objectContaining({ tokens: { input: 11, output: 4, total: 15 } })
    )
  })

  it('finalizes truncated text when max_tokens is reached without a tool call', async () => {
    const client = {
      send: vi.fn(async () => ({
        stream: (async function* () {
          yield {
            contentBlockDelta: {
              contentBlockIndex: 0,
              delta: { text: 'Truncated answer' },
            },
          }
          yield { metadata: { usage: { inputTokens: 13, outputTokens: 7 } } }
          yield { messageStop: { stopReason: 'max_tokens' } }
        })(),
      })),
    }
    const onComplete = vi.fn()
    const timeSegments: Array<{ type: string }> = []
    const stream = createBedrockStreamingToolLoopStream({
      client: client as any,
      modelId: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
      request: {
        model: 'bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0',
      } as any,
      messages: [{ role: 'user', content: [{ text: 'answer' }] }],
      inferenceConfig: { temperature: 0.7, maxTokens: 7 },
      bedrockTools: [],
      toolChoice: undefined,
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any,
      timeSegments: timeSegments as any,
      onComplete,
    })

    await expect(collectStream(stream)).resolves.toEqual([
      { type: 'text_delta', text: 'Truncated answer', turn: 'pending' },
      { type: 'turn_end', turn: 'final' },
    ])
    expect(onComplete).toHaveBeenCalledWith(
      expect.objectContaining({
        content: 'Truncated answer',
        tokens: { input: 13, output: 7, total: 20 },
        iterations: 1,
      })
    )
    expect(timeSegments).toHaveLength(1)
    expect(timeSegments[0]).toMatchObject({
      type: 'model',
      finishReason: 'max_tokens',
      assistantContent: 'Truncated answer',
    })
  })

  it('rejects a max_tokens turn containing a partial tool call', async () => {
    const client = {
      send: vi.fn(async () => ({
        stream: (async function* () {
          yield {
            contentBlockStart: {
              contentBlockIndex: 0,
              start: { toolUse: { toolUseId: 'tooluse_partial', name: 'http_request' } },
            },
          }
          yield {
            contentBlockDelta: {
              contentBlockIndex: 0,
              delta: { toolUse: { input: '{"url":' } },
            },
          }
          yield { metadata: { usage: { inputTokens: 13, outputTokens: 7 } } }
          yield { messageStop: { stopReason: 'max_tokens' } }
        })(),
      })),
    }
    const stream = createBedrockStreamingToolLoopStream({
      client: client as any,
      modelId: 'us.anthropic.claude-sonnet-4-5-20250929-v1:0',
      request: {
        model: 'bedrock/anthropic.claude-sonnet-4-5-20250929-v1:0',
        tools: [
          {
            id: 'http_request',
            name: 'http_request',
            description: 'HTTP',
            parameters: { type: 'object', properties: {}, required: [] },
          },
        ],
      } as any,
      messages: [{ role: 'user', content: [{ text: 'answer' }] }],
      inferenceConfig: { temperature: 0.7, maxTokens: 7 },
      bedrockTools: [
        {
          toolSpec: {
            name: 'http_request',
            description: 'HTTP',
            inputSchema: { json: { type: 'object', properties: {} } },
          },
        },
      ],
      toolChoice: { auto: {} },
      logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() } as any,
      timeSegments: [],
      onComplete: vi.fn(),
    })
    const captured: AgentStreamEvent[] = []
    const reader = stream.getReader()
    let streamError: unknown

    try {
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        captured.push(value)
      }
    } catch (error) {
      streamError = error
    }

    expect(streamError).toMatchObject({
      message: 'Bedrock returned tool use with stop reason max_tokens',
    })
    expect(captured).toContainEqual({
      type: 'tool_call_start',
      id: 'tooluse_partial',
      name: 'http_request',
    })
    expect(captured).toContainEqual({
      type: 'tool_call_end',
      id: 'tooluse_partial',
      name: 'http_request',
      status: 'error',
    })
    expect(mockExecuteTool).not.toHaveBeenCalled()
  })
})
