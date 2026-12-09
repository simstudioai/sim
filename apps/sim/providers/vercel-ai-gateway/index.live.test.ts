import { writeFile } from 'node:fs/promises'
import { getErrorMessage } from '@sim/utils/errors'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { listProviderModels } from '@/lib/provider-models/application/list-models'
import type { StreamingExecution } from '@/executor/types'
import { executeProviderRequest } from '@/providers'
import type { ProviderRequest, ProviderResponse } from '@/providers/types'

vi.unmock('@/tools/registry')
vi.unmock('@/tools/metadata')
vi.unmock('@/tools/metadata-outputs')

const results: Array<{
  name: string
  status: 'passed' | 'failed'
  durationMs: number
  error?: string
  measurement?: Record<string, number>
}> = []
const apiKey = process.env.VERCEL_AI_GATEWAY_API_KEY
const reportPath = process.env.VERCEL_AI_GATEWAY_REPORT_PATH
const model = 'vercel-ai-gateway/google/gemini-3-flash'
const upstreamModels = [
  'vercel-ai-gateway/openai/gpt-5-mini',
  'vercel-ai-gateway/anthropic/claude-haiku-4.5',
  'vercel-ai-gateway/google/gemini-3-flash',
]

/** Runs one acceptance check; a returned `measurement` is written to the report, not asserted. */
async function check(name: string, run: () => Promise<unknown>) {
  const start = Date.now()
  try {
    const output = await run()
    const measurement =
      output && typeof output === 'object' ? (output as Record<string, number>) : undefined
    results.push({ name, status: 'passed', durationMs: Date.now() - start, measurement })
  } catch (error) {
    results.push({
      name,
      status: 'failed',
      durationMs: Date.now() - start,
      error: getErrorMessage(error),
    })
    throw error
  }
}

async function execute(request: Partial<ProviderRequest> = {}) {
  expect(vi.isMockFunction(globalThis.fetch)).toBe(false)
  return executeProviderRequest('vercel-ai-gateway', {
    model,
    apiKey,
    temperature: 0,
    maxTokens: 2048,
    abortSignal: AbortSignal.timeout(90_000),
    messages: [{ role: 'user', content: 'Reply with only the result of 6 times 7.' }],
    ...request,
  })
}

beforeAll(async () => {
  await check('configuration', async () => {
    if (!reportPath)
      throw new Error('Set VERCEL_AI_GATEWAY_REPORT_PATH to a writable JSON report path')
    if (!apiKey) throw new Error('Set VERCEL_AI_GATEWAY_API_KEY to a Vercel AI Gateway API key')
  })
})

afterAll(async () => {
  if (reportPath)
    await writeFile(
      reportPath,
      JSON.stringify({ recordedAt: new Date().toISOString(), results }, null, 2)
    )
})

describe('Vercel AI Gateway live acceptance', () => {
  it('lists no models without a key, so the picker stays unchanged', async () => {
    await check('no-key-listing', async () => {
      await expect(listProviderModels('vercel-ai-gateway', { principal: null })).resolves.toEqual(
        []
      )
    })
  }, 60_000)

  it('rejects invalid credentials over the real API', async () => {
    await check('invalid-credentials', async () => {
      await expect(execute({ apiKey: 'invalid-vercel-ai-gateway-key' })).rejects.toThrow(/401|403/)
    })
  }, 60_000)

  it.each(upstreamModels)(
    'serves %s through the gateway',
    async (gatewayModel) => {
      await check(`model:${gatewayModel}`, async () => {
        const result = (await execute({ model: gatewayModel })) as ProviderResponse
        expect(result.content).toContain('42')
        expect(result.tokens?.total).toBeGreaterThan(0)
      })
    },
    120_000
  )

  it('streams the answer and final usage', async () => {
    await check('stream', async () => {
      const result = (await execute({ stream: true })) as StreamingExecution
      const reader = result.stream.getReader()
      while (!(await reader.read()).done) {}
      const execution = await result.execution
      expect(execution.output.content).toContain('42')
      expect(execution.output.tokens?.total).toBeGreaterThan(0)
    })
  }, 60_000)

  it.each(upstreamModels)(
    'returns a JSON-schema answer from %s',
    async (gatewayModel) => {
      await check(`structured-output:${gatewayModel}`, async () => {
        const result = (await execute({
          model: gatewayModel,
          responseFormat: {
            name: 'answer',
            schema: {
              type: 'object',
              properties: { answer: { type: 'integer' } },
              required: ['answer'],
              additionalProperties: false,
            },
          },
        })) as ProviderResponse
        expect(JSON.parse(result.content)).toEqual({ answer: 42 })
      })
    },
    60_000
  )

  it.each(upstreamModels)(
    'feeds an HTTP tool result back into the answer from %s',
    async (gatewayModel) => {
      await check(`tool-loop:${gatewayModel}`, async () => {
        const result = (await execute({
          model: gatewayModel,
          messages: [
            {
              role: 'user',
              content:
                'Fetch https://example.com using the tool, then report the HTTP status code.',
            },
          ],
          tools: [
            {
              id: 'http_request',
              description: 'Fetch the example page',
              usageControl: 'auto',
              params: { url: 'https://example.com', method: 'GET' },
              parameters: { type: 'object', properties: {}, required: [] },
            },
          ],
        })) as ProviderResponse
        expect(result.toolCalls?.some((call) => call.name === 'http_request' && call.success)).toBe(
          true
        )
        expect(result.content).toContain('200')
      })
    },
    120_000
  )

  const reasoningPrompt: ProviderRequest['messages'] = [
    {
      role: 'user',
      content:
        'In one sentence: will a parcel shipped yesterday from Delhi to Mumbai likely arrive today?',
    },
  ]

  it.each([
    ['vercel-ai-gateway/google/gemini-3.6-flash', { thinkingLevel: 'minimal' }],
    ['vercel-ai-gateway/openai/gpt-5-mini', { reasoningEffort: 'minimal' }],
  ])(
    'answers on %s at minimal and records the output tokens against unset',
    async (gatewayModel, level) => {
      await check(`reasoning-level:${gatewayModel}`, async () => {
        const base = { model: gatewayModel, messages: reasoningPrompt }
        const unset = (await execute(base)) as ProviderResponse
        const minimal = (await execute({ ...base, ...level })) as ProviderResponse
        expect(unset.content.length).toBeGreaterThan(0)
        expect(minimal.content.length).toBeGreaterThan(0)
        return {
          unsetOutputTokens: unset.tokens?.output ?? 0,
          minimalOutputTokens: minimal.tokens?.output ?? 0,
        }
      })
    },
    120_000
  )

  it('keeps minimal thinking through a tool loop and structured output', async () => {
    await check('reasoning-level:tool-loop-structured', async () => {
      const result = (await execute({
        model: 'vercel-ai-gateway/google/gemini-3.6-flash',
        thinkingLevel: 'minimal',
        messages: [
          {
            role: 'user',
            content: 'Fetch https://example.com using the tool, then report the HTTP status code.',
          },
        ],
        tools: [
          {
            id: 'http_request',
            description: 'Fetch the example page',
            usageControl: 'auto',
            params: { url: 'https://example.com', method: 'GET' },
            parameters: { type: 'object', properties: {}, required: [] },
          },
        ],
        responseFormat: {
          name: 'status',
          schema: {
            type: 'object',
            properties: { status: { type: 'integer' } },
            required: ['status'],
            additionalProperties: false,
          },
        },
      })) as ProviderResponse
      expect(result.toolCalls?.some((call) => call.name === 'http_request' && call.success)).toBe(
        true
      )
      expect(JSON.parse(result.content)).toEqual({ status: 200 })
    })
  }, 120_000)

  it('calls a forced tool from Claude with a thinking level set', async () => {
    await check('reasoning-level:claude-forced-tool', async () => {
      const result = (await execute({
        model: 'vercel-ai-gateway/anthropic/claude-sonnet-4.6',
        thinkingLevel: 'high',
        messages: [
          {
            role: 'user',
            content: 'Fetch https://example.com using the tool, then report the HTTP status code.',
          },
        ],
        tools: [
          {
            id: 'http_request',
            description: 'Fetch the example page',
            usageControl: 'force',
            params: { url: 'https://example.com', method: 'GET' },
            parameters: { type: 'object', properties: {}, required: [] },
          },
        ],
      })) as ProviderResponse
      expect(result.toolCalls?.some((call) => call.name === 'http_request' && call.success)).toBe(
        true
      )
    })
  }, 120_000)
})
