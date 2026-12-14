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
const apiKey = process.env.MINIMAX_API_KEY
const reportPath = process.env.MINIMAX_REPORT_PATH
const model = 'minimax/minimax-m3.1-flash'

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
  return executeProviderRequest('minimax', {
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
    if (!reportPath) throw new Error('Set MINIMAX_REPORT_PATH to a writable JSON report path')
    if (!apiKey) throw new Error('Set MINIMAX_API_KEY to a funded platform.minimax.io API key')
  })
})

afterAll(async () => {
  if (reportPath)
    await writeFile(
      reportPath,
      JSON.stringify({ recordedAt: new Date().toISOString(), results }, null, 2)
    )
})

describe('MiniMax live acceptance', () => {
  it('rejects invalid credentials over the real API', async () => {
    await check('invalid-credentials', async () => {
      await expect(execute({ apiKey: 'invalid-minimax-test-key' })).rejects.toThrow(/401|403/)
    })
  }, 60_000)

  it.each(getProviderModels('minimax'))(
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

  it('streams thinking separately from the answer', async () => {
    await check('stream-thinking', async () => {
      const result = (await execute({ stream: true, reasoningEffort: 'low' })) as StreamingExecution
      const events = await readEvents(result)
      const thinking = events.filter((event) => event.type === 'thinking_delta')
      const text = events.map((event) => (event.type === 'text_delta' ? event.text : '')).join('')
      expect(thinking.length).toBeGreaterThan(0)
      expect(text).toContain('42')
      expect(text).not.toMatch(/<think|<\/think>/i)
      const execution = await result.execution
      expect(execution.output.content).toContain('42')
      expect(execution.output.tokens?.total).toBeGreaterThan(0)
    })
  }, 90_000)

  it('returns a JSON-schema answer through the prompt fallback', async () => {
    await check('structured-output', async () => {
      const result = (await execute({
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
  }, 90_000)

  it('executes an HTTP tool with automatic tool choice and feeds its result back', async () => {
    await check('tool-loop', async () => {
      const result = (await execute({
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
