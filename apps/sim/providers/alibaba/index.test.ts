import { collectStream } from '@sim/testing/helpers/async'
import { jsonResponse } from '@sim/testing/helpers/http'
import { providersMock } from '@sim/testing/mocks/providers.mock'
import { providersTraceEnrichmentMock } from '@sim/testing/mocks/providers-trace-enrichment.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { StreamingExecution } from '@/executor/types'
import { alibabaProvider } from '@/providers/alibaba'
import type { ProviderRequest, ProviderToolConfig } from '@/providers/types'

vi.mock('@/providers', () => providersMock)
vi.mock('@/providers/trace-enrichment', () => providersTraceEnrichmentMock)

const REQUEST = {
  apiKey: 'model-studio-test-key',
  messages: [{ role: 'user' as const, content: 'Return the answer.' }],
}

const TOOL: ProviderToolConfig = {
  id: 'http_request',
  description: 'Fetch a URL',
  params: {},
  parameters: { type: 'object', properties: {}, required: [] },
  usageControl: 'auto',
}

function completion(content: string) {
  return {
    id: 'chatcmpl-alibaba',
    object: 'chat.completion',
    created: 1,
    model: 'qwen',
    choices: [{ index: 0, message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 },
  }
}

function sse() {
  const chunks = [
    { choices: [{ index: 0, delta: { content: '42' }, finish_reason: 'stop' }] },
    { choices: [], usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } },
  ]
  return new Response(
    `${chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join('')}data: [DONE]\n\n`,
    { headers: { 'content-type': 'text/event-stream' } }
  )
}

/** Runs one request and returns every Chat Completions payload it sent. */
async function capturePayloads(request: Partial<ProviderRequest> & { model: string }) {
  const payloads: Array<Record<string, unknown>> = []
  vi.mocked(fetch).mockImplementation(async (_url, init) => {
    const payload = JSON.parse(String(init?.body))
    payloads.push(payload)
    return payload.stream ? sse() : jsonResponse(completion('{"answer":42}'))
  })
  const result = await alibabaProvider.executeRequest({ ...REQUEST, ...request })
  if ('stream' in result) await collectStream((result as StreamingExecution).stream)
  return payloads
}

describe('Alibaba Model Studio thinking and structured-output wire contract', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn())
  })

  it('turns thinking off on a non-streaming call to a stream-only-thinking model', async () => {
    const payloads = await capturePayloads({ model: 'qwen3.8-27b' })
    expect(payloads).toHaveLength(1)
    expect(payloads[0].enable_thinking).toBe(false)
  })

  it('turns thinking off on the tool-loop calls of a streaming request', async () => {
    const payloads = await capturePayloads({ model: 'qwen3.8-27b', stream: true, tools: [TOOL] })
    expect(payloads.length).toBeGreaterThan(0)
    for (const payload of payloads) {
      expect(payload.stream).toBeFalsy()
      expect(payload.enable_thinking).toBe(false)
    }
  })

  it('keeps thinking on when a stream-only-thinking model streams', async () => {
    const payloads = await capturePayloads({
      model: 'qwen3.8-27b',
      stream: true,
      reasoningEffort: 'low',
    })
    expect(payloads).toHaveLength(1)
    expect(payloads[0].stream).toBe(true)
    expect(payloads[0].enable_thinking).toBeUndefined()
    expect(payloads[0].reasoning_effort).toBe('low')
  })

  it.each(['qwen4-max', 'qwen3.8-flash'])(
    'sends effort none on %s as enable_thinking false',
    async (model) => {
      const payloads = await capturePayloads({ model, reasoningEffort: 'none' })
      expect(payloads[0].enable_thinking).toBe(false)
      expect(payloads[0]).not.toHaveProperty('reasoning_effort')
    }
  )

  it.each(['qwen4-max', 'qwen3.7-plus', 'qwen3.8-flash'])(
    'requests structured output on %s through the prompt, never response_format',
    async (model) => {
      const payloads = await capturePayloads({
        model,
        responseFormat: {
          name: 'answer',
          schema: { type: 'object', properties: { answer: { type: 'integer' } } },
        },
      })
      expect(payloads[0]).not.toHaveProperty('response_format')
      const messages = payloads[0].messages as Array<{ content: string }>
      expect(messages.at(-1)?.content).toContain('JSON Schema')
    }
  )
})
