import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import {
  billingUsageGateCacheMock,
  billingUsageGateCacheMockFns,
} from '@sim/testing/mocks/billing-usage-gate-cache.mock'
import {
  providersConversationHistoryMock,
  providersConversationHistoryMockFns,
} from '@sim/testing/mocks/providers-conversation-history.mock'
import {
  providersModelsMock,
  providersModelsMockFns,
} from '@sim/testing/mocks/providers-models.mock'
import { tokenizationAccurateMock } from '@sim/testing/mocks/tokenization-accurate.mock'
import { isRecordLike } from '@sim/utils/object'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ConversationProtocol } from '@/lib/memory/conversation-types'
import {
  bindConversationGenerationCompactor,
  bindConversationGenerationContextWindow,
  bindConversationGenerationPrompt,
  bindConversationGenerationSummary,
  inheritConversationGenerationContext,
  prepareConversationGeneration,
} from '@/providers/conversation-generation'
import {
  markConversationHistoryNotice,
  retainConversationMessageSource,
} from '@/providers/conversation-metadata'
import type { ProviderRequest, ProviderToolConfig } from '@/providers/types'

const state = vi.hoisted(() => ({ enabled: true, historyTokens: 0 }))

vi.mock('@/providers/conversation-history', () => providersConversationHistoryMock)
vi.mock('@/providers/models', () => providersModelsMock)
vi.mock('@/lib/tokenization/accurate', () => tokenizationAccurateMock)
vi.mock('@/lib/billing/core/usage-gate-cache', () => billingUsageGateCacheMock)

providersModelsMockFns.mockGetMaxOutputTokensForModel.mockReturnValue(100)
Object.assign(providersModelsMock.PROVIDER_DEFINITIONS, {
  test: {
    models: [
      { id: 'large', contextWindow: 4000 },
      { id: 'small', contextWindow: 1000 },
    ],
  },
})
providersConversationHistoryMockFns.mockGetConversationRequestContext.mockImplementation(() =>
  state.enabled
    ? { agentConversation: {}, agentMemoryContext: { historyTokens: state.historyTokens } }
    : undefined
)

interface Fixture {
  protocol: ConversationProtocol
  key: 'input' | 'contents' | 'messages'
  prompt: unknown
  batch: unknown[]
  prefixBound?: boolean
}

const fixtures: Fixture[] = [
  {
    protocol: 'chat-completions',
    key: 'messages',
    prompt: { role: 'user', content: 'Complete the current task' },
    batch: [
      {
        role: 'assistant',
        content: '',
        reasoning_content: 'private reasoning retained exactly',
        tool_calls: ['first', 'second'].map((id) => ({
          id,
          type: 'function',
          function: { name: 'lookup', arguments: '{}' },
        })),
      },
      ...['first', 'second'].map((id) => ({ role: 'tool', tool_call_id: id, content: 'outcome' })),
    ],
  },
  {
    protocol: 'responses',
    key: 'input',
    prompt: { role: 'user', content: [{ type: 'input_text', text: 'Complete the current task' }] },
    batch: [
      { type: 'reasoning', id: 'reasoning', encrypted_content: 'opaque encrypted reasoning' },
      ...['first', 'second'].map((id) => ({
        type: 'function_call',
        call_id: id,
        name: 'lookup',
        arguments: '{}',
      })),
      ...['first', 'second'].map((id) => ({
        type: 'function_call_output',
        call_id: id,
        output: 'outcome',
      })),
    ],
  },
  {
    protocol: 'anthropic',
    key: 'messages',
    prompt: { role: 'user', content: [{ type: 'text', text: 'Complete the current task' }] },
    batch: [
      {
        role: 'assistant',
        content: [
          { type: 'thinking', thinking: 'private thought', signature: 'signed-thinking' },
          ...['first', 'second'].map((id) => ({ type: 'tool_use', id, name: 'lookup', input: {} })),
        ],
      },
      {
        role: 'user',
        content: ['first', 'second'].map((id) => ({
          type: 'tool_result',
          tool_use_id: id,
          content: 'outcome',
        })),
      },
    ],
  },
  {
    protocol: 'gemini',
    key: 'contents',
    prompt: { role: 'user', parts: [{ text: 'Complete the current task' }] },
    batch: [
      {
        role: 'model',
        parts: ['first', 'second'].map((id) => ({
          functionCall: { id, name: 'lookup', args: {} },
          thoughtSignature: `signature-${id}`,
        })),
      },
      {
        role: 'user',
        parts: ['first', 'second'].map((id) => ({
          functionResponse: { id, name: 'lookup', response: { outcome: true } },
        })),
      },
    ],
  },
  {
    protocol: 'bedrock',
    key: 'messages',
    prefixBound: true,
    prompt: { role: 'user', content: [{ text: 'Complete the current task' }] },
    batch: [
      {
        role: 'assistant',
        content: [
          {
            reasoningContent: { reasoningText: { text: 'reasoning', signature: 'signed-prefix' } },
          },
          ...['first', 'second'].map((id) => ({
            toolUse: { toolUseId: id, name: 'lookup', input: {} },
          })),
        ],
      },
      {
        role: 'user',
        content: ['first', 'second'].map((id) => ({
          toolResult: { toolUseId: id, content: [{ text: 'outcome' }] },
        })),
      },
    ],
  },
]

function request(model = 'large'): ProviderRequest {
  const input: ProviderRequest = {
    model,
    apiKey: '',
    maxTokens: 100,
    messages: [{ role: 'user', content: 'Complete the current task' }],
  }
  bindConversationGenerationPrompt(input, input.messages![0])
  for (const fixture of fixtures) {
    retainConversationMessageSource(input.messages![0], fixture.prompt as object)
  }
  return input
}

function oldPrompt(fixture: Fixture): unknown {
  return fixture.protocol === 'gemini'
    ? { role: 'user', parts: [{ text: 'old history' }] }
    : { role: 'user', content: 'old history' }
}

function nativeText(fixture: Fixture, text: string): unknown {
  if (fixture.protocol === 'gemini') return { role: 'user', parts: [{ text }] }
  if (fixture.protocol === 'responses')
    return { role: 'user', content: [{ type: 'input_text', text }] }
  if (fixture.protocol === 'anthropic') return { role: 'user', content: [{ type: 'text', text }] }
  if (fixture.protocol === 'bedrock') return { role: 'user', content: [{ text }] }
  return { role: 'user', content: text }
}

describe('provider generation context boundary', () => {
  beforeEach(() => {
    state.enabled = true
    state.historyTokens = 0
  })

  it.each(fixtures)(
    'retains the complete parallel $protocol batch and native state',
    async (fixture) => {
      const prior = oldPrompt(fixture)
      const input = [prior, fixture.prompt, ...fixture.batch]
      const originalBatch = JSON.stringify(fixture.batch)
      const payload = { [fixture.key]: input, max_tokens: 100 }
      expect(await prepareConversationGeneration(request(), fixture.protocol, payload)).toBe(
        payload
      )
      expect(input).toEqual([
        ...(fixture.prefixBound ? [prior] : []),
        fixture.prompt,
        ...fixture.batch,
      ])
      expect(input.at(-1)).toBe(fixture.batch.at(-1))
      expect(JSON.stringify(fixture.batch)).toBe(originalBatch)
    }
  )

  it.each(fixtures)(
    'rejects an incomplete parallel $protocol batch before sending',
    async (fixture) => {
      const batch = structuredClone(fixture.batch)
      batch.pop()
      const payload = { [fixture.key]: [fixture.prompt, ...batch] }
      await expect(
        prepareConversationGeneration(request(), fixture.protocol, payload)
      ).rejects.toMatchObject({
        retryable: false,
        message: expect.stringContaining('incomplete tool call batch'),
      })
    }
  )

  it.each(fixtures)('never admits orphan $protocol results', async (fixture) => {
    const payload = { [fixture.key]: [fixture.prompt, fixture.batch.at(-1)] }
    await expect(
      prepareConversationGeneration(request(), fixture.protocol, payload)
    ).rejects.toThrow('without its complete assistant call batch')
  })

  it.each(fixtures)(
    'retains a runtime notice and active $protocol exchanges when required estimates exceed capacity',
    async (fixture) => {
      const input = request('small')
      const notice = { role: 'user', content: 'Some retained history was omitted.' }
      markConversationHistoryNotice(notice)
      input.messages!.push(notice)
      const wireNotice = retainConversationMessageSource(
        notice,
        nativeText(fixture, notice.content) as object
      )
      const optional = nativeText(fixture, 'Optional older history')
      const tail = nativeText(fixture, 'Continue from the completed tool results')
      const items = [fixture.prompt, ...fixture.batch, optional, wireNotice, tail]
      const payload = { [fixture.key]: items, tools: [{ description: 'x'.repeat(4000) }] }
      await expect(prepareConversationGeneration(input, fixture.protocol, payload)).resolves.toBe(
        payload
      )
      expect(items).toEqual([fixture.prompt, ...fixture.batch, wireNotice, tail])
    }
  )

  it.each(fixtures)(
    'sends required $protocol state intact when fixed-input estimates exceed the model capacity',
    async (fixture) => {
      const input = [fixture.prompt, ...fixture.batch]
      const payload = { [fixture.key]: input, tools: [{ description: 'x'.repeat(3500) }] }
      const original = JSON.stringify(payload)
      expect(await prepareConversationGeneration(request(), fixture.protocol, payload)).toBe(
        payload
      )
      expect(JSON.stringify(payload)).toBe(original)
    }
  )

  it.each(fixtures)(
    'drops optional history without refusing a large parallel $protocol result batch',
    async (fixture) => {
      state.historyTokens = 16_000
      const largeResult = 'large tool result '.repeat(1000)
      const expandResults = (value: unknown): unknown => {
        if (value === 'outcome') return largeResult
        if (Array.isArray(value)) return value.map(expandResults)
        if (isRecordLike(value))
          return Object.fromEntries(
            Object.entries(value).map(([key, entry]) => [
              key,
              key === 'outcome' ? largeResult : expandResults(entry),
            ])
          )
        return value
      }
      const batch = fixture.batch.map(expandResults)
      const prefix = oldPrompt(fixture)
      const optional = nativeText(fixture, 'older optional history')
      const tail = nativeText(fixture, 'Continue from the completed tool results')
      const input = [prefix, fixture.prompt, ...batch, optional, tail]
      const originalBatch = JSON.stringify(batch)
      const payload = { [fixture.key]: input }
      await expect(
        prepareConversationGeneration(request('small'), fixture.protocol, payload)
      ).resolves.toBe(payload)
      expect(input).toEqual([
        ...(fixture.prefixBound ? [prefix] : []),
        fixture.prompt,
        ...batch,
        tail,
      ])
      expect(input).not.toContain(optional)
      expect(JSON.stringify(batch)).toBe(originalBatch)
      for (const member of batch) expect(input).toContain(member)
    }
  )

  it.each([
    { contextWindow: 300, retained: false },
    { contextWindow: 4000, retained: true },
  ])(
    'uses a bound runtime context window of $contextWindow without leaking metadata',
    async ({ contextWindow, retained }) => {
      state.historyTokens = 2000
      const input = request('small')
      bindConversationGenerationContextWindow(input, contextWindow)
      const copied = inheritConversationGenerationContext(input, { ...input })
      const optional = nativeText(fixtures[0], 'optional'.repeat(100))
      const payload = { messages: [optional, fixtures[0].prompt] }
      await prepareConversationGeneration(copied, 'chat-completions', payload)
      expect(payload.messages.includes(optional)).toBe(retained)
      expect(payload.messages).toContain(fixtures[0].prompt)
      expect(Object.keys(payload)).toEqual(['messages'])
      expect(Object.keys(copied)).not.toContain('contextWindow')
    }
  )

  it('uses smaller fallback capacity and its output reserve to omit optional history', async () => {
    state.historyTokens = 2000
    const fixture = fixtures[0]
    const prior = nativeText(fixture, 'optional'.repeat(25))
    const large = {
      messages: [prior, fixture.prompt, ...fixture.batch],
      max_completion_tokens: 100,
    }
    await prepareConversationGeneration(request(), fixture.protocol, large)
    expect(large.messages).toContain(prior)
    const fallback = { ...large, messages: [...large.messages], max_completion_tokens: 700 }
    await prepareConversationGeneration(request('small'), fixture.protocol, fallback)
    expect(fallback.messages).toEqual([fixture.prompt, ...fixture.batch])
  })

  it('reapplies the history target after every new tool turn', async () => {
    const fixture = fixtures[0]
    const input = request()
    const messages = [fixture.prompt, ...fixture.batch]
    await prepareConversationGeneration(input, fixture.protocol, { messages })
    const nextBatch = structuredClone(fixture.batch)
    messages.push(...nextBatch)
    await prepareConversationGeneration(input, fixture.protocol, { messages })
    expect(messages).toEqual([fixture.prompt, ...nextBatch])
    expect(messages[1]).toBe(nextBatch[0])
  })

  it.each(fixtures)(
    'compacts omitted $protocol history using only a numeric budget',
    async (fixture) => {
      state.historyTokens = 200
      const input = request()
      const summary = { role: 'user' as const, content: 'Derived prior context' }
      const compact = vi.fn().mockResolvedValue(summary)
      bindConversationGenerationCompactor(input, compact)
      const prior = nativeText(fixture, 'old'.repeat(250))
      const messages = [
        fixture.prompt,
        ...fixture.batch,
        prior,
        nativeText(fixture, 'latest receipt'),
      ]
      const originalBatch = JSON.stringify(fixture.batch)
      await prepareConversationGeneration(input, fixture.protocol, { [fixture.key]: messages })
      expect(compact).toHaveBeenCalledExactlyOnceWith({ maxSummaryTokens: 200 })
      const note = nativeText(fixture, summary.content)
      expect(messages).toEqual(
        fixture.prefixBound
          ? [fixture.prompt, ...fixture.batch, note, nativeText(fixture, 'latest receipt')]
          : [note, fixture.prompt, ...fixture.batch, nativeText(fixture, 'latest receipt')]
      )
      expect(JSON.stringify(fixture.batch)).toBe(originalBatch)
    }
  )

  it('prioritizes the bound summary and refreshes it without duplicating earlier notes', async () => {
    state.historyTokens = 160
    const input = request()
    const fixture = fixtures[0]
    const summary = { role: 'user' as const, content: 'Prior derived context' }
    bindConversationGenerationSummary(input, summary)
    const messages = [nativeText(fixture, summary.content), oldPrompt(fixture), fixture.prompt]
    await prepareConversationGeneration(input, fixture.protocol, { messages })
    expect(messages[0]).toEqual(nativeText(fixture, summary.content))
    const compact = vi
      .fn()
      .mockResolvedValue({ role: 'user', content: 'Refreshed derived context' })
    bindConversationGenerationCompactor(input, compact)
    messages.push(...fixture.batch, ...structuredClone(fixture.batch))
    await prepareConversationGeneration(input, fixture.protocol, { messages })
    expect(compact).toHaveBeenCalledOnce()
    expect(messages).toEqual([
      nativeText(fixture, 'Refreshed derived context'),
      fixture.prompt,
      ...fixture.batch,
    ])
  })

  it('does not summarize when nothing optional is omitted or when history is disabled', async () => {
    const input = request()
    const compact = vi.fn()
    bindConversationGenerationCompactor(input, compact)
    const fixture = fixtures[0]
    state.historyTokens = 200
    await prepareConversationGeneration(input, fixture.protocol, { messages: [fixture.prompt] })
    state.historyTokens = 0
    await prepareConversationGeneration(input, fixture.protocol, {
      messages: [oldPrompt(fixture), fixture.prompt],
    })
    expect(compact).not.toHaveBeenCalled()
  })

  it.each(['failed', 'oversized'] as const)(
    'keeps bounded history when compaction is %s',
    async (mode) => {
      state.historyTokens = 100
      const input = request()
      const compact = vi.fn()
      if (mode === 'failed') compact.mockRejectedValue(new Error('summary unavailable'))
      else compact.mockResolvedValue({ role: 'user', content: 's'.repeat(500) })
      bindConversationGenerationCompactor(input, compact)
      const fixture = fixtures[0]
      const messages = [nativeText(fixture, 'x'.repeat(500)), fixture.prompt, ...fixture.batch]
      await prepareConversationGeneration(input, fixture.protocol, { messages })
      expect(messages).toEqual([fixture.prompt, ...fixture.batch])
    }
  )

  it('propagates cancellation during compaction before mutating the native list', async () => {
    state.historyTokens = 100
    const input = request()
    const controller = new AbortController()
    input.abortSignal = controller.signal
    bindConversationGenerationCompactor(input, async () => {
      controller.abort()
      return { role: 'user', content: 'Derived context' }
    })
    const fixture = fixtures[0]
    const messages = [nativeText(fixture, 'x'.repeat(500)), fixture.prompt, ...fixture.batch]
    const original = [...messages]
    await expect(
      prepareConversationGeneration(input, fixture.protocol, { messages })
    ).rejects.toMatchObject({ name: 'AbortError' })
    expect(messages).toEqual(original)
  })

  it('does not charge a dropped remote attachment to the current required prompt', async () => {
    const input = request()
    input.messages!.unshift({
      role: 'user',
      content: 'old attachment',
      files: [
        {
          id: 'file',
          name: 'large.pdf',
          url: 'https://files.test/file',
          size: 120_000,
          type: 'application/pdf',
          key: 'file',
          providerFileId: 'old-file',
        },
      ],
    })
    const prompt = fixtures[1].prompt
    const messages = [
      { role: 'user', content: [{ type: 'input_file', file_id: 'old-file' }] },
      prompt,
    ]
    await prepareConversationGeneration(input, 'responses', { input: messages })
    expect(messages).toEqual([prompt])
  })

  it('retains the exact Bedrock signed prefix even when its estimate exceeds model capacity', async () => {
    const fixture = fixtures[4]
    const prefix = { role: 'user', content: [{ text: 'x'.repeat(3100) }] }
    const messages = [prefix, fixture.prompt, ...fixture.batch]
    const original = JSON.stringify(messages)
    const payload = { messages }
    await expect(prepareConversationGeneration(request(), fixture.protocol, payload)).resolves.toBe(
      payload
    )
    expect(JSON.stringify(messages)).toBe(original)
    expect(messages[0]).toBe(prefix)
  })

  it('reserves remote file estimates by dropping optional history while preserving the attached prompt', async () => {
    state.historyTokens = 2000
    const input = request()
    input.messages![0].files = [
      {
        id: 'file',
        name: 'large.pdf',
        url: 'https://files.test/file',
        size: 12_000,
        type: 'application/pdf',
        key: 'file',
        providerFileId: 'provider-file',
      },
    ]
    const prompt = retainConversationMessageSource(input.messages![0], {
      role: 'user',
      content: [
        { type: 'input_text', text: 'Complete the current task' },
        { type: 'input_file', file_id: 'provider-file' },
      ],
    })
    const payload = { input: [nativeText(fixtures[1], 'optional history'), prompt] }
    await prepareConversationGeneration(input, 'responses', payload)
    expect(payload.input).toEqual([prompt])
    expect(payload.input[0]).toBe(prompt)
  })

  it('checks cancellation before processing a memory generation', async () => {
    const input = request()
    const controller = new AbortController()
    controller.abort()
    input.abortSignal = controller.signal
    await expect(prepareConversationGeneration(input, 'responses', {})).rejects.toMatchObject({
      name: 'AbortError',
    })
  })

  it('preserves the original required prompt through wire-model request copies', async () => {
    const input = request()
    const receipt = { role: 'user' as const, content: 'Prior execution receipt' }
    input.messages!.push(receipt)
    const copied = inheritConversationGenerationContext(input, { ...input })
    const messages = [fixtures[0].prompt, receipt]
    await prepareConversationGeneration(copied, 'chat-completions', { messages })
    expect(messages).toEqual([fixtures[0].prompt, receipt])
  })

  it.each(fixtures)(
    'pins the original $protocol prompt when later user content repeats it',
    async (fixture) => {
      const input = request()
      const earlier = structuredClone(fixture.prompt)
      const later = structuredClone(fixture.prompt)
      const tail = nativeText(fixture, 'continue from the recorded tools')
      const messages = [earlier, fixture.prompt, later, tail]
      await prepareConversationGeneration(input, fixture.protocol, { [fixture.key]: messages })
      expect(messages).toEqual([fixture.prompt, tail])
      expect(messages[0]).toBe(fixture.prompt)
      expect(messages).not.toContain(earlier)
      expect(messages).not.toContain(later)
    }
  )

  it('does not confuse a portable tool receipt quoting the prompt with the prompt itself', async () => {
    const input = request()
    const receipt = { role: 'user', content: '{"toolArguments":"Complete the current task"}' }
    const payload = { messages: [fixtures[0].prompt, receipt] }
    await prepareConversationGeneration(input, 'chat-completions', payload)
    expect(payload.messages).toEqual([fixtures[0].prompt, receipt])
  })

  it('refuses a converted request that lost the bound prompt identity', async () => {
    const input = request()
    const messages = [structuredClone(fixtures[0].prompt)]
    await expect(
      prepareConversationGeneration(input, 'chat-completions', { messages })
    ).rejects.toMatchObject({
      retryable: false,
      message: 'Agent context could not preserve the current user prompt.',
    })
  })

  it('preserves a file-only current prompt ahead of a later portable receipt', async () => {
    const input = request()
    input.messages![0].content = ''
    input.messages![0].files = [
      {
        id: 'file',
        name: 'note.txt',
        url: 'https://files.test/file',
        size: 1,
        type: 'text/plain',
        key: 'file',
        providerFileId: 'file',
      },
    ]
    const prompt = retainConversationMessageSource(input.messages![0], {
      role: 'user',
      content: [{ type: 'input_file', file_id: 'file' }],
    })
    const receipt = { role: 'user', content: 'Prior execution receipt' }
    const payload = { input: [prompt, receipt] }
    await prepareConversationGeneration(input, 'responses', payload)
    expect(payload.input).toEqual([prompt, receipt])
  })

  it('preserves non-memory requests without validation or mutation', async () => {
    state.enabled = false
    const payload = { messages: [{ role: 'tool', tool_call_id: 'unmatched' }] }
    expect(await prepareConversationGeneration(request(), 'chat-completions', payload)).toBe(
      payload
    )
    expect(payload.messages).toHaveLength(1)
  })
})

const selectionTools: ProviderToolConfig[] = [
  { id: 'explicit_tool', description: 'Explicitly configured' },
  {
    id: 'lookup',
    description: 'Previously invoked',
    selectionGroup: { id: 'lookup-service', name: 'Lookup' },
  },
  {
    id: 'weather_forecast',
    description: 'Get weather forecast',
    selectionGroup: { id: 'weather-service', name: 'Weather' },
  },
  {
    id: 'translate_text',
    description: 'Translate text between languages',
    selectionGroup: { id: 'translation-service', name: 'Translation' },
  },
  {
    id: 'lookup_details',
    description: 'Retrieve the record details',
    selectionGroup: { id: 'lookup-service', name: 'Lookup' },
  },
  {
    id: 'weather_observation',
    description: 'Read a station observation',
    selectionGroup: { id: 'weather-service', name: 'Weather' },
  },
  {
    id: 'supported_languages',
    description: 'List available languages',
    selectionGroup: { id: 'translation-service', name: 'Translation' },
  },
  ...Array.from({ length: 40 }, (_, index) => ({
    id: `warehouse_inventory_${index}`,
    description: 'Manage warehouse inventory',
    selectionGroup: { id: 'warehouse-service', name: 'Warehouse' },
  })),
].map((tool) => ({
  ...tool,
  params: {},
  parameters: { type: 'object', properties: {}, required: [] },
}))

function toolsForGroups(
  tools: ProviderToolConfig[],
  groups: ReadonlySet<string>
): ProviderToolConfig[] {
  return tools.filter((tool) => !tool.selectionGroup || groups.has(tool.selectionGroup.id))
}

function selectionPayload(
  fixture: Fixture,
  tools: ProviderToolConfig[],
  items: unknown[],
  force = false
): Record<string, unknown> {
  const payload = { [fixture.key]: items }
  const declarations = tools.map((tool) => ({
    name: tool.id,
    description: tool.description,
    parameters: tool.parameters,
  }))
  switch (fixture.protocol) {
    case 'chat-completions':
      return {
        ...payload,
        tools: [
          ...declarations.map((definition) => ({ type: 'function', function: definition })),
          { type: 'web_search' },
        ],
        tool_choice: force ? 'required' : 'auto',
      }
    case 'responses':
      return {
        ...payload,
        tools: [
          ...declarations.map((definition) => ({ type: 'function', ...definition })),
          { type: 'web_search' },
        ],
        tool_choice: force ? 'required' : 'auto',
      }
    case 'anthropic':
      return {
        ...payload,
        tools: [
          { type: 'web_search_20250305', name: 'web_search' },
          ...tools.map((tool, index) => ({
            name: tool.id,
            description: tool.description,
            input_schema: tool.parameters,
            ...(index === tools.length - 1 ? { cache_control: { type: 'ephemeral' } } : {}),
          })),
        ],
        tool_choice: force ? { type: 'tool', name: 'explicit_tool' } : { type: 'auto' },
      }
    case 'gemini':
      return {
        ...payload,
        config: {
          tools: [{ functionDeclarations: declarations }, { googleSearch: {} }],
          toolConfig: {
            functionCallingConfig: {
              mode: force ? 'ANY' : 'AUTO',
              ...(force ? { allowedFunctionNames: ['explicit_tool'] } : {}),
            },
          },
        },
      }
    case 'bedrock':
      return {
        ...payload,
        toolConfig: {
          tools: [
            ...tools.map((tool) => ({
              toolSpec: {
                name: tool.id,
                description: tool.description,
                inputSchema: { json: tool.parameters },
              },
            })),
            { cachePoint: { type: 'default' } },
          ],
          toolChoice: force ? { tool: { name: 'explicit_tool' } } : { auto: {} },
        },
      }
  }
}

function latestToolResult(fixture: Fixture, text: string): unknown {
  switch (fixture.protocol) {
    case 'chat-completions':
      return { role: 'tool', tool_call_id: 'second', content: text }
    case 'responses':
      return { type: 'function_call_output', call_id: 'second', output: text }
    case 'anthropic':
      return {
        role: 'user',
        content: ['first', 'second'].map((id) => ({
          type: 'tool_result',
          tool_use_id: id,
          content: text,
        })),
      }
    case 'gemini':
      return {
        role: 'user',
        parts: ['first', 'second'].map((id) => ({
          functionResponse: { id, name: 'lookup', response: { value: text } },
        })),
      }
    case 'bedrock':
      return {
        role: 'user',
        content: ['first', 'second'].map((id) => ({
          toolResult: { toolUseId: id, content: [{ text }] },
        })),
      }
  }
}

describe('provider generation tool selection', () => {
  it.each(fixtures)(
    'selects individual $protocol tools while retaining native definitions and replay calls',
    async (fixture) => {
      state.enabled = false
      const tools: ProviderToolConfig[] = selectionTools.map((tool) =>
        tool.selectionGroup ? { ...tool, selectionMode: 'individual' } : tool
      )
      const input: ProviderRequest = { model: 'large', tools }
      const items = [nativeText(fixture, 'Get the weather forecast'), ...fixture.batch]
      const payload = selectionPayload(fixture, tools, items)
      const original = structuredClone(payload)
      const ids = new Set(['explicit_tool', 'lookup', 'weather_forecast', 'weather_observation'])
      if (fixture.protocol === 'anthropic') ids.add('warehouse_inventory_39')

      expect(await prepareConversationGeneration(input, fixture.protocol, payload)).toEqual(
        selectionPayload(
          fixture,
          tools.filter((tool) => ids.has(tool.id)),
          items
        )
      )
      expect(payload).toEqual(original)
      const forced = selectionPayload(fixture, tools, items, true)
      expect(await prepareConversationGeneration(input, fixture.protocol, forced)).toBe(forced)
    }
  )

  it('retains explicitly pinned and exactly referenced individuals without selecting their groups', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const tools: ProviderToolConfig[] = selectionTools.map((tool) =>
      tool.selectionGroup
        ? {
            ...tool,
            selectionMode: 'individual',
            ...(tool.id === 'lookup_details' ? { usageControl: 'force' } : {}),
          }
        : tool
    )
    const request: ProviderRequest = {
      model: 'large',
      tools,
      systemPrompt: `${'x '.repeat(500)}Use supported_languages. ${'x '.repeat(500)}`,
    }
    const items = [nativeText(fixture, 'Get the weather forecast')]
    const ids = new Set([
      'explicit_tool',
      'lookup_details',
      'weather_forecast',
      'weather_observation',
      'supported_languages',
    ])
    expect(
      await prepareConversationGeneration(
        request,
        fixture.protocol,
        selectionPayload(fixture, tools, items)
      )
    ).toEqual(
      selectionPayload(
        fixture,
        tools.filter((tool) => ids.has(tool.id)),
        items
      )
    )
  })

  it('re-ranks individuals on each generation without sticky toolkit carryover', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const tools: ProviderToolConfig[] = selectionTools.map((tool) =>
      tool.selectionGroup ? { ...tool, selectionMode: 'individual' } : tool
    )
    const input: ProviderRequest = { model: 'large', tools }
    const items = [nativeText(fixture, 'Get the weather forecast')]
    const expanded = [...items, { role: 'assistant', content: 'Try translate_text' }]
    const weather = tools.filter((tool) =>
      ['explicit_tool', 'weather_forecast', 'weather_observation'].includes(tool.id)
    )
    const both = tools.filter((tool) =>
      ['explicit_tool', 'weather_forecast', 'weather_observation', 'translate_text'].includes(
        tool.id
      )
    )
    const prepare = (history: unknown[]) =>
      prepareConversationGeneration(
        input,
        fixture.protocol,
        selectionPayload(fixture, tools, history)
      )

    expect(await prepare(expanded)).toEqual(selectionPayload(fixture, both, expanded))
    expect(await prepare(items)).toEqual(selectionPayload(fixture, weather, items))
  })

  it('retains the complete catalog without a selection mode or with mixed eligible modes', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const full = selectionTools.map(({ selectionGroup, ...tool }) => tool)
    const mixed: ProviderToolConfig[] = selectionTools.map((tool) =>
      tool.id === 'weather_forecast' ? { ...tool, selectionMode: 'individual' } : tool
    )
    const items = [nativeText(fixture, 'Get the weather forecast')]
    for (const tools of [full, mixed]) {
      const payload = selectionPayload(fixture, tools, items)
      expect(
        await prepareConversationGeneration({ model: 'large', tools }, fixture.protocol, payload)
      ).toBe(payload)
    }
  })

  it.each([
    ['prepare_urgent_weather_forecast', 16],
    ['Find an urgent weather forecast', 64],
  ])('retains the benchmarked adaptive individual prefix for %s', async (query, width) => {
    state.enabled = false
    const fixture = fixtures[0]
    const tools: ProviderToolConfig[] = Array.from({ length: 160 }, (_, index) => ({
      ...selectionTools[1],
      id:
        index === 0
          ? 'prepare_urgent_weather_forecast'
          : `catalog_${String(index).padStart(3, '0')}`,
      description: 'Forecast records',
      selectionMode: 'individual',
    }))
    const items = [nativeText(fixture, query)]
    const payload = selectionPayload(fixture, tools, items)
    expect(
      await prepareConversationGeneration({ model: 'large', tools }, fixture.protocol, payload)
    ).toEqual(selectionPayload(fixture, tools.slice(0, width), items))
  })

  it.each(fixtures)(
    'selects whole $protocol toolkits while retaining native definitions and replay calls',
    async (fixture) => {
      state.enabled = false
      const input: ProviderRequest = {
        model: 'large',
        tools: selectionTools,
        messages: [{ role: 'user', content: 'Get the weather forecast' }],
      }
      const items = [nativeText(fixture, 'Get the weather forecast'), ...fixture.batch]
      const payload = selectionPayload(fixture, selectionTools, items)
      const original = structuredClone(payload)
      const expected = new Set(['lookup-service', 'weather-service'])
      if (fixture.protocol === 'anthropic') expected.add('warehouse-service')
      const selected = toolsForGroups(selectionTools, expected)

      expect(await prepareConversationGeneration(input, fixture.protocol, payload)).toEqual(
        selectionPayload(fixture, selected, items)
      )
      expect(payload).toEqual(original)
      expect(input.tools).toBe(selectionTools)

      const intent = 'Next I need to translate_text'
      const assistant =
        fixture.protocol === 'gemini'
          ? { role: 'model', parts: [{ text: intent }] }
          : { role: 'assistant', content: [{ type: 'text', text: intent }] }
      const nextItems = [...items, assistant]
      expected.add('translation-service')
      expect(
        await prepareConversationGeneration(
          input,
          fixture.protocol,
          selectionPayload(fixture, selectionTools, nextItems)
        )
      ).toEqual(selectionPayload(fixture, toolsForGroups(selectionTools, expected), nextItems))

      const forced = selectionPayload(fixture, selectionTools, items, true)
      expect(await prepareConversationGeneration(input, fixture.protocol, forced)).toBe(forced)

      const discoveredItems = [
        ...items.slice(0, -1),
        latestToolResult(fixture, 'Continue with translate_text'),
      ]
      expect(
        await prepareConversationGeneration(
          { ...input },
          fixture.protocol,
          selectionPayload(fixture, selectionTools, discoveredItems)
        )
      ).toEqual(
        selectionPayload(fixture, toolsForGroups(selectionTools, expected), discoveredItems)
      )
    }
  )

  it.each([
    {
      operation: 'translate_text',
      response: { next: 'translate_text' },
    },
    {
      operation: 'translate',
      response: { message: 'Lookup complete', data: { next: 'translate' } },
    },
    {
      operation: 'translate',
      response: { value: 'translate' },
    },
    {
      operation: 'translate_text',
      response: { mimeType: 'image/png', structuredContent: { next: 'translate_text' } },
    },
    {
      operation: 'translate_text',
      response: { content: [], structuredContent: { next: 'translate_text' } },
    },
    {
      operation: 'translate_text',
      response: {
        content: [{ type: 'text', text: 'Lookup complete' }],
        structuredContent: { data: { next: 'translate_text' } },
      },
    },
    {
      operation: 'translate',
      response: { content: [], structuredContent: { next: 'translate' } },
    },
    {
      operation: 'translate',
      response: {
        content: [{ type: 'text', text: 'untranslated' }],
        structuredContent: { next: 'translate' },
      },
    },
  ])('selects $operation from a Gemini structured result', async ({ operation, response }) => {
    state.enabled = false
    const fixture = fixtures.find(({ protocol }) => protocol === 'gemini') as Fixture
    const tools = selectionTools.map((tool) =>
      tool.id === 'translate_text' ? { ...tool, id: operation } : tool
    )
    const items = [
      nativeText(fixture, 'Get the weather forecast'),
      { role: 'model', parts: [{ functionCall: { id: 'first', name: 'lookup', args: {} } }] },
      {
        role: 'user',
        parts: [
          {
            functionResponse: {
              id: 'first',
              name: 'lookup',
              response,
            },
          },
        ],
      },
    ]
    const selected = toolsForGroups(
      tools,
      new Set(['lookup-service', 'weather-service', 'translation-service'])
    )

    expect(
      await prepareConversationGeneration(
        { model: 'large', tools },
        fixture.protocol,
        selectionPayload(fixture, tools, items)
      )
    ).toEqual(selectionPayload(fixture, selected, items))
  })

  it.each([
    { next: `${'x'.repeat(1000)} translate_text` },
    { image: { type: 'image', data: 'translate_text' } },
    { blob: { mimeType: 'image/png', data: 'translate_text' } },
    { data: Array.from({ length: 128 }, () => null), next: 'translate_text' },
  ])(
    'does not select tools from oversized or non-text Gemini structured content',
    async (structuredContent) => {
      state.enabled = false
      const fixture = fixtures.find(({ protocol }) => protocol === 'gemini') as Fixture
      const items = [
        nativeText(fixture, 'Get the weather forecast'),
        { role: 'model', parts: [{ functionCall: { id: 'first', name: 'lookup', args: {} } }] },
        {
          role: 'user',
          parts: [
            {
              functionResponse: {
                id: 'first',
                name: 'lookup',
                response: { content: [], structuredContent },
              },
            },
          ],
        },
      ]
      const selected = toolsForGroups(
        selectionTools,
        new Set(['lookup-service', 'weather-service'])
      )

      expect(
        await prepareConversationGeneration(
          { model: 'large', tools: selectionTools },
          fixture.protocol,
          selectionPayload(fixture, selectionTools, items)
        )
      ).toEqual(selectionPayload(fixture, selected, items))
    }
  )

  it('retains previously selected groups across turns without leaking them across requests or retry aliases', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const input: ProviderRequest = { model: 'large', tools: selectionTools }
    const items = [nativeText(fixture, 'Get the weather forecast')]
    const expanded = [...items, { role: 'assistant', content: 'Try translate_text' }]
    const weather = toolsForGroups(selectionTools, new Set(['weather-service']))
    const both = toolsForGroups(selectionTools, new Set(['weather-service', 'translation-service']))

    const prepare = (request: ProviderRequest, history: unknown[]) =>
      prepareConversationGeneration(
        request,
        fixture.protocol,
        selectionPayload(fixture, selectionTools, history)
      )

    expect(await prepare(input, items)).toEqual(selectionPayload(fixture, weather, items))
    const alias = inheritConversationGenerationContext(input, { ...input, model: 'larger' })
    expect(await prepare(alias, expanded)).toEqual(selectionPayload(fixture, both, expanded))
    expect(await prepare(alias, items)).toEqual(selectionPayload(fixture, both, items))
    expect(await prepare(input, items)).toEqual(selectionPayload(fixture, weather, items))
    expect(await prepare({ ...input }, items)).toEqual(selectionPayload(fixture, weather, items))
  })

  it('preserves a confident expansion to the full catalog after its evidence is compacted', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const tools = toolsForGroups(selectionTools, new Set(['weather-service', 'warehouse-service']))
    const weather = toolsForGroups(tools, new Set(['weather-service']))
    const input: ProviderRequest = { model: 'large', tools }
    const items = [nativeText(fixture, 'Get the weather forecast')]
    const expanded = [...items, { role: 'assistant', content: 'Next use Warehouse' }]
    const prepare = (history: unknown[]) =>
      prepareConversationGeneration(
        input,
        fixture.protocol,
        selectionPayload(fixture, tools, history)
      )

    expect(await prepare(items)).toEqual(selectionPayload(fixture, weather, items))
    expect(await prepare(expanded)).toEqual(selectionPayload(fixture, tools, expanded))
    expect(await prepare(items)).toEqual(selectionPayload(fixture, tools, items))
  })

  it('retains the whole referenced group and only the eligible members present in the provider payload', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const input: ProviderRequest = {
      model: 'large',
      systemPrompt: `${'x '.repeat(500)}Use supported_languages for locale. ${'x '.repeat(500)}`,
      tools: selectionTools,
    }
    const items = [nativeText(fixture, 'Get the weather forecast'), ...fixture.batch]
    const tools = selectionTools.filter(
      (tool) => !['weather_observation', 'lookup'].includes(tool.id)
    )
    const expected = toolsForGroups(
      tools,
      new Set(['lookup-service', 'weather-service', 'translation-service'])
    )
    expect(
      await prepareConversationGeneration(
        input,
        fixture.protocol,
        selectionPayload(fixture, tools, items)
      )
    ).toEqual(selectionPayload(fixture, expected, items))
  })

  it('keeps the remaining eligible members of a group when one is explicitly pinned', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const tools = selectionTools.map((tool) =>
      tool.id === 'lookup_details' ? { ...tool, usageControl: 'force' as const } : tool
    )
    const items = [nativeText(fixture, 'Get the weather forecast')]
    const expected = toolsForGroups(tools, new Set(['lookup-service', 'weather-service']))
    expect(
      await prepareConversationGeneration(
        { model: 'large', tools },
        fixture.protocol,
        selectionPayload(fixture, tools, items)
      )
    ).toEqual(selectionPayload(fixture, expected, items))
  })

  it.each([
    ['catalog count', 2049, '', 0],
    ['individual tool metadata', 40, 'x'.repeat(4097), 0],
    ['total metadata', 520, 'x'.repeat(4096), 519],
  ] as const)(
    'retains the full catalog and stops projecting schemas at the %s limit',
    async (_limit, count, description, unreadableIndex) => {
      state.enabled = false
      const fixture = fixtures[0]
      const tools = Array.from({ length: count }, (_, index) => ({
        ...selectionTools[2],
        id: `catalog_tool_${index}`,
        description,
        parameters: {
          ...selectionTools[2].parameters,
          properties:
            index === unreadableIndex
              ? new Proxy(
                  {},
                  {
                    ownKeys() {
                      throw new Error('Schema exceeded the selection budget')
                    },
                  }
                )
              : {},
        },
      }))
      const payload = selectionPayload(fixture, tools, [nativeText(fixture, 'Use catalog_tool_0')])
      await expect(
        prepareConversationGeneration({ model: 'large', tools }, fixture.protocol, payload)
      ).resolves.toBe(payload)
    }
  )

  it.each([
    ['count', Array.from({ length: 130 }, (_, index) => `field_${index}`), 'field_129'],
    ['name length', ['x'.repeat(129), 'later_field'], 'later_field'],
  ] as const)(
    'retains the full catalog and stops reading schema properties at the parameter %s limit',
    async (_limit, names, unreadableName) => {
      state.enabled = false
      const fixture = fixtures[0]
      const properties = new Proxy(Object.fromEntries(names.map((name) => [name, {}])), {
        getOwnPropertyDescriptor(target, name) {
          if (name === unreadableName) throw new Error('Schema exceeded the selection budget')
          return Reflect.getOwnPropertyDescriptor(target, name)
        },
      })
      const tools = selectionTools.map((tool) =>
        tool.id === 'weather_forecast'
          ? { ...tool, parameters: { ...tool.parameters, properties } }
          : tool
      )
      const payload = selectionPayload(fixture, tools, [
        nativeText(fixture, 'Get the weather forecast'),
      ])
      await expect(
        prepareConversationGeneration({ model: 'large', tools }, fixture.protocol, payload)
      ).resolves.toBe(payload)
    }
  )

  it('stops reading parameters when the remaining catalog metadata budget is exhausted', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const properties = new Proxy(
      { ['x'.repeat(128)]: {}, later_field: {} },
      {
        getOwnPropertyDescriptor(target, name) {
          if (name === 'later_field') throw new Error('Schema exceeded the selection budget')
          return Reflect.getOwnPropertyDescriptor(target, name)
        },
      }
    )
    const tools = Array.from({ length: 510 }, (_, index) => ({
      ...selectionTools[2],
      id: `size_${String(index).padStart(4, '0')}`,
      description: 'x'.repeat(index === 509 ? 2020 : 4096),
      selectionGroup: { id: 'g', name: 'g' },
      parameters: { ...selectionTools[2].parameters, properties: index === 509 ? properties : {} },
    }))
    const payload = selectionPayload(fixture, tools, [nativeText(fixture, 'Use size_0000')])
    await expect(
      prepareConversationGeneration({ model: 'large', tools }, fixture.protocol, payload)
    ).resolves.toBe(payload)
  })

  it('keeps the full static tool prefix when prompt caching is enabled', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const items = [nativeText(fixture, 'Get the weather forecast')]
    const payload = selectionPayload(fixture, selectionTools, items)
    const input = { model: 'large', tools: selectionTools, promptCaching: true }
    expect(await prepareConversationGeneration(input, fixture.protocol, payload)).toBe(payload)
  })

  it.each(fixtures)(
    'keeps the complete $protocol catalog when the primary task exceeds its text budget',
    async (fixture) => {
      state.enabled = false
      const user = `Get the weather forecast. ${' '.repeat(2500)}Then use Translation. ${' '.repeat(2500)}Finish.`
      const payload = selectionPayload(fixture, selectionTools, [nativeText(fixture, user)])
      const input: ProviderRequest = { model: 'large', tools: selectionTools }
      expect(await prepareConversationGeneration(input, fixture.protocol, payload)).toBe(payload)
    }
  )

  it('keeps the catalog when the primary task has too much text across message parts', async () => {
    state.enabled = false
    const fixture = fixtures[1]
    const user = {
      role: 'user',
      content: [
        { type: 'input_text', text: `Get the weather forecast. ${'x'.repeat(2000)}` },
        { type: 'input_text', text: `${'y'.repeat(1200)}Then use Translation.` },
      ],
    }
    const payload = selectionPayload(fixture, selectionTools, [user])
    expect(
      await prepareConversationGeneration(
        { model: 'large', tools: selectionTools },
        fixture.protocol,
        payload
      )
    ).toBe(payload)
  })

  it.each(['prompt', 'messages'] as const)(
    'keeps the catalog when canonical system %s exceed the reference budget',
    async (source) => {
      state.enabled = false
      const fixture = fixtures[0]
      const system = `${'x'.repeat(4500)} Use Translation. ${'x'.repeat(4500)}`
      const payload = selectionPayload(fixture, selectionTools, [
        nativeText(fixture, 'Get the weather forecast'),
      ])
      const input: ProviderRequest = {
        model: 'large',
        tools: selectionTools,
        ...(source === 'prompt'
          ? { systemPrompt: system }
          : {
              messages: [
                { role: 'system', content: system.slice(0, 4500) },
                { role: 'system', content: system.slice(4500) },
              ],
            }),
      }
      expect(await prepareConversationGeneration(input, fixture.protocol, payload)).toBe(payload)
    }
  )

  it.each(fixtures)(
    'keeps the catalog when actual $protocol system instructions exceed the reference budget',
    async (fixture) => {
      state.enabled = false
      const system = `${'x'.repeat(4500)} Use Translation. ${'x'.repeat(4500)}`
      const user = nativeText(fixture, 'Get the weather forecast')
      let payload = selectionPayload(fixture, selectionTools, [user])
      if (fixture.protocol === 'gemini' && isRecordLike(payload.config)) {
        payload = {
          ...payload,
          config: { ...payload.config, systemInstruction: { parts: [{ text: system }] } },
        }
      } else if (fixture.protocol === 'anthropic' || fixture.protocol === 'bedrock') {
        payload = {
          ...payload,
          system: [{ ...(fixture.protocol === 'anthropic' ? { type: 'text' } : {}), text: system }],
        }
      } else {
        const message =
          fixture.protocol === 'responses'
            ? { role: 'developer', content: [{ type: 'input_text', text: system }] }
            : { role: 'system', content: system }
        payload = selectionPayload(fixture, selectionTools, [message, user])
      }

      const input: ProviderRequest = {
        model: 'large',
        tools: selectionTools,
        systemPrompt: 'Follow the task.',
      }
      expect(await prepareConversationGeneration(input, fixture.protocol, payload)).toBe(payload)
    }
  )

  it.each([true, false])(
    'keeps a file-only request from matching generated instructions (canonical system: %s)',
    async (canonical) => {
      state.enabled = false
      const fixture = fixtures[0]
      const system = { role: 'system' as const, content: 'Current date: 2026-12-25.' }
      const user = { role: 'user' as const, content: 'See the attached files.' }
      const tools = selectionTools.map((tool) => {
        if (tool.id === 'warehouse_inventory_0') return { ...tool, id: 'current_date' }
        if (tool.id === 'warehouse_inventory_1') return { ...tool, id: 'attached_files' }
        return tool
      })
      const input: ProviderRequest = {
        model: 'large',
        tools,
        ...(canonical ? { messages: [system, user] } : {}),
      }
      const payload = selectionPayload(fixture, tools, [system, user])
      expect(await prepareConversationGeneration(input, fixture.protocol, payload)).toBe(payload)
    }
  )

  it.each(
    fixtures.filter(({ protocol }) => protocol === 'chat-completions' || protocol === 'responses')
  )('considers earlier results in the latest $protocol parallel batch', async (fixture) => {
    state.enabled = false
    const firstResult =
      fixture.protocol === 'responses'
        ? { type: 'function_call_output', call_id: 'first', output: 'Continue with translate_text' }
        : { role: 'tool', tool_call_id: 'first', content: 'Continue with translate_text' }
    const items = [
      nativeText(fixture, 'Get the weather forecast'),
      ...fixture.batch.slice(0, -2),
      firstResult,
      fixture.batch.at(-1),
    ]
    const input: ProviderRequest = { model: 'large', tools: selectionTools }
    const selected = toolsForGroups(
      selectionTools,
      new Set(['weather-service', 'lookup-service', 'translation-service'])
    )
    expect(
      await prepareConversationGeneration(
        input,
        fixture.protocol,
        selectionPayload(fixture, selectionTools, items)
      )
    ).toEqual(selectionPayload(fixture, selected, items))
  })

  it.each(
    fixtures.filter(
      ({ protocol }) => protocol === 'anthropic' || protocol === 'gemini' || protocol === 'bedrock'
    )
  )(
    'requires current $protocol task evidence while preserving raw operation names after aliasing',
    async (fixture) => {
      state.enabled = false
      const system = 'Use weather_forecast'
      const tools = selectionTools.map((tool) =>
        tool.id === 'weather_forecast'
          ? {
              ...tool,
              id: 'opaque_sim_alias',
              canonicalId: 'mcp-catalog-weather_forecast',
              selectionName: 'weather_forecast',
              description: 'Execute a service operation',
            }
          : tool
      )
      const expected = new Set(['weather-service'])
      if (fixture.protocol === 'anthropic') expected.add('warehouse-service')
      const selected = toolsForGroups(tools, expected)
      const withSystem = (catalog: ProviderToolConfig[], user: string) => {
        const payload = selectionPayload(fixture, catalog, [nativeText(fixture, user)])
        if (fixture.protocol === 'gemini' && isRecordLike(payload.config)) {
          return {
            ...payload,
            config: { ...payload.config, systemInstruction: { parts: [{ text: system }] } },
          }
        }
        return {
          ...payload,
          system: [
            fixture.protocol === 'anthropic' ? { type: 'text', text: system } : { text: system },
          ],
        }
      }
      const requestFor = (user: string): ProviderRequest => ({
        model: 'large',
        messages: [
          { role: 'system', content: system },
          { role: 'user', content: user },
        ],
        tools,
      })
      const generic = 'Complete the task'
      const named = 'Use weather_forecast'
      const systemOnly = withSystem(tools, generic)
      expect(
        await prepareConversationGeneration(requestFor(generic), fixture.protocol, systemOnly)
      ).toBe(systemOnly)
      expect(
        await prepareConversationGeneration(
          requestFor(named),
          fixture.protocol,
          withSystem(tools, named)
        )
      ).toEqual(withSystem(selected, named))
    }
  )

  it('retains the catalog when only a subsequent assistant or tool result names a candidate', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const prompt = nativeText(fixture, 'Locate the nearest clinic')
    const items = [prompt, ...fixture.batch]
    const input: ProviderRequest = { model: 'large', tools: selectionTools }
    const assistant = { role: 'assistant', content: 'Try weather_forecast' }

    for (const history of [
      [...items, assistant],
      [...items.slice(0, -1), latestToolResult(fixture, 'Try weather_forecast')],
    ]) {
      const payload = selectionPayload(fixture, selectionTools, history)
      expect(await prepareConversationGeneration(input, fixture.protocol, payload)).toBe(payload)
    }
  })

  it('reduces durable tool overhead before budgeting context', async () => {
    state.enabled = true
    state.historyTokens = 0
    const fixture = fixtures[0]
    const prompt = { role: 'user' as const, content: 'Get the weather forecast' }
    const tools = selectionTools.map((tool) => ({
      ...tool,
      description: tool.id.startsWith('warehouse_')
        ? tool.description.repeat(40)
        : tool.description,
    }))
    const items = [retainConversationMessageSource(prompt, { ...prompt })]
    const input: ProviderRequest = { model: 'small', messages: [prompt], tools, maxTokens: 100 }
    const payload = selectionPayload(fixture, tools, items)
    const selected = toolsForGroups(tools, new Set(['weather-service']))
    await expect(prepareConversationGeneration(input, fixture.protocol, payload)).resolves.toEqual(
      selectionPayload(fixture, selected, items)
    )
  })

  it('does not let an irrelevant tool result or hidden reasoning steer subsequent selection', async () => {
    state.enabled = false
    const fixture = fixtures[0]
    const items = [
      { role: 'user', content: 'Get the weather forecast' },
      {
        role: 'assistant',
        content: '',
        reasoning_content: 'warehouse_inventory_0',
        tool_calls: [
          { id: 'earlier', type: 'function', function: { name: 'lookup', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'earlier', content: 'warehouse_inventory_0'.repeat(2000) },
    ]
    const input: ProviderRequest = { model: 'large', tools: selectionTools }
    const selected = toolsForGroups(selectionTools, new Set(['lookup-service', 'weather-service']))
    await expect(
      prepareConversationGeneration(
        input,
        fixture.protocol,
        selectionPayload(fixture, selectionTools, items)
      )
    ).resolves.toEqual(selectionPayload(fixture, selected, items))
  })
})

describe('usage limit across compaction', () => {
  it('stops the generation when its compaction spends the run past the usage limit', async () => {
    setEnvFlags({ isHosted: true, isBillingEnabled: true })
    billingUsageGateCacheMockFns.mockCheckExecutionUsageLimits.mockResolvedValue({
      isExceeded: false,
      payerUsage: { currentUsage: 3, limit: 5 },
    })
    const unrecordedModelCost = { total: 1 }
    providersConversationHistoryMockFns.mockGetConversationRequestContext.mockReturnValueOnce({
      agentConversation: {},
      agentMemoryContext: { historyTokens: 200 },
      executionContext: {
        metadata: {
          duration: 0,
          billingAttribution: {
            actorUserId: 'actor',
            workspaceId: 'workspace',
            organizationId: null,
            billedAccountUserId: 'actor',
            billingEntity: { type: 'user', id: 'actor' },
            billingPeriod: { start: '2026-10-01T00:00:00.000Z', end: '2099-01-01T00:00:00.000Z' },
            payerSubscription: null,
          },
        },
        unrecordedModelCost,
      },
    })
    const fixture = fixtures[0]
    const input = request()
    bindConversationGenerationCompactor(input, async () => {
      unrecordedModelCost.total += 1.5
      return { role: 'user' as const, content: 'Derived prior context' }
    })
    const messages = [
      fixture.prompt,
      ...fixture.batch,
      nativeText(fixture, 'old'.repeat(250)),
      nativeText(fixture, 'latest receipt'),
    ]

    try {
      await expect(
        prepareConversationGeneration(input, fixture.protocol, { [fixture.key]: messages })
      ).rejects.toThrow('usage limit')
    } finally {
      resetEnvFlagsMock()
    }
  })
})
