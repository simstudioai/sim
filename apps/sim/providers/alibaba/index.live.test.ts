import { writeFile } from 'node:fs/promises'
import { getErrorMessage } from '@sim/utils/errors'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import type { StreamingExecution } from '@/executor/types'
import { executeProviderRequest } from '@/providers'
import { getProviderModels } from '@/providers/models'
import type { AgentStreamEvent } from '@/providers/stream-events'
import type { ProviderRequest, ProviderResponse, ProviderToolConfig } from '@/providers/types'

vi.hoisted(() => {
  process.env.MAX_TOOL_ITERATIONS = '1'
})
vi.unmock('@/tools/registry')
vi.unmock('@/tools/metadata')
vi.unmock('@/tools/metadata-outputs')

const results: Array<{
  name: string
  status: 'passed' | 'failed'
  durationMs: number
  error?: string
}> = []
const apiKey = process.env.ALIBABA_API_KEY
const reportPath = process.env.ALIBABA_REPORT_PATH
const model = 'qwen4-max'
/** Thinks only on streaming calls, so Sim turns its thinking off on every other call. */
const streamOnlyThinkingModel = 'qwen3.8-27b'

const FETCH_TOOL: ProviderToolConfig = {
  id: 'http_request',
  description: 'Fetch a URL over HTTP GET',
  usageControl: 'auto',
  params: { method: 'GET' },
  parameters: {
    type: 'object',
    properties: { url: { type: 'string', description: 'The URL to fetch' } },
    required: ['url'],
  },
}

async function check(name: string, run: () => Promise<void>) {
  const start = Date.now()
  try {
    await run()
    results.push({ name, status: 'passed', durationMs: Date.now() - start })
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
  return executeProviderRequest('alibaba', {
    model,
    apiKey,
    maxTokens: 4096,
    abortSignal: AbortSignal.timeout(90_000),
    messages: [{ role: 'user', content: 'Reply with only the result of 6 times 7.' }],
    ...request,
  })
}

async function readEvents(result: StreamingExecution): Promise<AgentStreamEvent[]> {
  const events: AgentStreamEvent[] = []
  const reader = result.stream.getReader()
  for (let next = await reader.read(); !next.done; next = await reader.read()) {
    events.push(next.value as AgentStreamEvent)
  }
  return events
}

beforeAll(async () => {
  await check('configuration', async () => {
    if (!reportPath) throw new Error('Set ALIBABA_REPORT_PATH to a writable JSON report path')
    if (!apiKey)
      throw new Error('Set ALIBABA_API_KEY to a funded Model Studio key from the Singapore region')
  })
})

afterAll(async () => {
  if (reportPath)
    await writeFile(
      reportPath,
      JSON.stringify({ recordedAt: new Date().toISOString(), results }, null, 2)
    )
})

describe('Alibaba Cloud Model Studio live acceptance', () => {
  it('rejects invalid credentials over the real API', async () => {
    await check('invalid-credentials', async () => {
      await expect(execute({ apiKey: 'invalid-model-studio-test-key' })).rejects.toThrow(/401|403/)
    })
  }, 60_000)

  it.each(getProviderModels('alibaba'))(
    'serves catalog model %s without streaming',
    async (catalogModel) => {
      await check(`catalog:${catalogModel}`, async () => {
        const result = (await execute({ model: catalogModel })) as ProviderResponse
        expect(result.content).toContain('42')
        expect(result.content).not.toMatch(/<think|<\/think>/i)
        expect(result.tokens?.total).toBeGreaterThan(0)
        expect(result.model).toBe(catalogModel)
      })
    },
    120_000
  )

  it.each([model, streamOnlyThinkingModel])(
    'streams %s thinking separately from the answer',
    async (streamModel) => {
      await check(`stream-thinking:${streamModel}`, async () => {
        const result = (await execute({
          model: streamModel,
          stream: true,
          reasoningEffort: 'low',
        })) as StreamingExecution
        const events = await readEvents(result)
        const thinking = events.filter((event) => event.type === 'thinking_delta')
        const text = events.map((event) => (event.type === 'text_delta' ? event.text : '')).join('')
        expect(thinking.length).toBeGreaterThan(0)
        expect(text).toContain('42')
        const execution = await result.execution
        expect(execution.output.content).toContain('42')
        expect(execution.output.tokens?.total).toBeGreaterThan(0)
      })
    },
    90_000
  )

  it('turns thinking off for effort none', async () => {
    await check('effort-none', async () => {
      const result = (await execute({
        stream: true,
        reasoningEffort: 'none',
      })) as StreamingExecution
      const events = await readEvents(result)
      expect(events.some((event) => event.type === 'thinking_delta')).toBe(false)
      expect((await result.execution).output.content).toContain('42')
    })
  }, 60_000)

  it.each(getProviderModels('alibaba'))(
    'returns a JSON-schema answer from %s through the prompt',
    async (catalogModel) => {
      await check(`structured-output:${catalogModel}`, async () => {
        const result = (await execute({
          model: catalogModel,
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
    120_000
  )

  it('runs an automatic tool loop on the stream-only-thinking model without streaming', async () => {
    await check('tool-loop:auto', async () => {
      const result = (await execute({
        model: streamOnlyThinkingModel,
        messages: [
          {
            role: 'user',
            content: 'Fetch https://example.com using the tool, then report the HTTP status code.',
          },
        ],
        tools: [FETCH_TOOL],
      })) as ProviderResponse
      expect(result.toolCalls?.some((call) => call.name === 'http_request' && call.success)).toBe(
        true
      )
      expect(result.content).toContain('200')
    })
  }, 120_000)

  it('runs a forced tool loop on the stream-only-thinking model while streaming', async () => {
    await check('tool-loop:force', async () => {
      const result = (await execute({
        model: streamOnlyThinkingModel,
        stream: true,
        messages: [
          {
            role: 'user',
            content: 'Fetch https://example.com using the tool, then report the HTTP status code.',
          },
        ],
        tools: [{ ...FETCH_TOOL, usageControl: 'force' }],
      })) as StreamingExecution
      await readEvents(result)
      const { output } = await result.execution
      expect(
        output.toolCalls?.list.some((call) => call.name === 'http_request' && !call.error)
      ).toBe(true)
      expect(output.content).toContain('200')
    })
  }, 120_000)

  it('answers with tool_choice none once the tool loop reaches its cap', async () => {
    await check('iteration-cap', async () => {
      const result = (await execute({
        messages: [
          {
            role: 'user',
            content:
              'Use the tool to fetch https://example.com. Then use the tool again to fetch the URL of the first link on that page. Then report both HTTP status codes.',
          },
        ],
        tools: [FETCH_TOOL],
      })) as ProviderResponse
      expect(
        result.timing?.timeSegments?.some(
          (segment) => segment.name === 'Final answer after tool iteration limit'
        )
      ).toBe(true)
      expect(result.content).toContain('200')
    })
  }, 180_000)
})
