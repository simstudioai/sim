import { writeFile } from 'node:fs/promises'
import { getErrorMessage } from '@sim/utils/errors'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { scalewayProjectBaseUrl } from '@/lib/api-key/scaleway-project'
import { listProviderModels } from '@/lib/provider-models/application/list-models'
import type { StreamingExecution } from '@/executor/types'
import { executeProviderRequest } from '@/providers'
import { scalewayProvider } from '@/providers/scaleway'
import type { ProviderRequest, ProviderResponse } from '@/providers/types'

vi.unmock('@/tools/registry')
vi.unmock('@/tools/metadata')
vi.unmock('@/tools/metadata-outputs')

const results: Array<{
  name: string
  status: 'passed' | 'failed'
  durationMs: number
  error?: string
}> = []
const apiKey = process.env.SCALEWAY_API_KEY
const projectId = process.env.SCALEWAY_PROJECT_ID
const reportPath = process.env.SCALEWAY_REPORT_PATH
const model = 'scaleway/qwen3.8-27b'
const liveModels = [
  'scaleway/gpt-oss-120b',
  'scaleway/mistral-small-3.2-24b-instruct-2506',
  'scaleway/qwen3.8-27b',
]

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
  return executeProviderRequest('scaleway', {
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
    if (!reportPath) throw new Error('Set SCALEWAY_REPORT_PATH to a writable JSON report path')
    if (!apiKey) throw new Error('Set SCALEWAY_API_KEY to a Scaleway secret key')
  })
})

afterAll(async () => {
  if (reportPath)
    await writeFile(
      reportPath,
      JSON.stringify({ recordedAt: new Date().toISOString(), results }, null, 2)
    )
})

describe('Scaleway live acceptance', () => {
  it('lists no models without a key, so the picker stays unchanged', async () => {
    await check('no-key-listing', async () => {
      await expect(listProviderModels('scaleway', { principal: null })).resolves.toEqual([])
    })
  }, 60_000)

  it('rejects invalid credentials over the real API', async () => {
    await check('invalid-credentials', async () => {
      await expect(execute({ apiKey: 'invalid-scaleway-key' })).rejects.toThrow(/401|403/)
    })
  }, 60_000)

  it.each(liveModels)(
    'serves %s over the real API',
    async (liveModel) => {
      await check(`model:${liveModel}`, async () => {
        const result = (await execute({ model: liveModel })) as ProviderResponse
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

  it.each(liveModels)(
    'returns a JSON-schema answer from %s',
    async (liveModel) => {
      await check(`structured-output:${liveModel}`, async () => {
        const result = (await execute({
          model: liveModel,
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

  it.each(liveModels)(
    'feeds an HTTP tool result back into the answer from %s',
    async (liveModel) => {
      await check(`tool-loop:${liveModel}`, async () => {
        const result = (await execute({
          model: liveModel,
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

  it.skipIf(!projectId)(
    'answers through a Project URL',
    async () => {
      await check('project', async () => {
        const result = (await scalewayProvider.executeRequest({
          model,
          apiKey,
          byokBaseUrl: scalewayProjectBaseUrl(projectId ?? ''),
          messages: [{ role: 'user', content: 'Reply with only the result of 6 times 7.' }],
        })) as ProviderResponse
        expect(result.content).toContain('42')
      })
    },
    120_000
  )
})
