import { describe, expect, it } from 'vitest'
import { ExaBlock } from '@/blocks/blocks/exa'
import { agentTool } from '@/tools/exa/agent'
import { getContentsTool } from '@/tools/exa/get_contents'
import { searchTool } from '@/tools/exa/search'
import { applyFreshness, resolveCategory } from '@/tools/exa/utils'

const API_KEY = 'test-key'

function searchBody(params: Record<string, unknown>) {
  return searchTool.request.body?.({ query: 'q', apiKey: API_KEY, ...params } as never) as Record<
    string,
    any
  >
}

describe('applyFreshness', () => {
  it('sends maxAgeHours alone, since Exa 400s when both controls are present', () => {
    const target: Record<string, unknown> = {}
    applyFreshness(target, { maxAgeHours: 24, livecrawl: 'never' })
    expect(target).toEqual({ maxAgeHours: 24 })
  })

  it('treats maxAgeHours of 0 as a real value rather than falsy', () => {
    const target: Record<string, unknown> = {}
    applyFreshness(target, { maxAgeHours: 0, livecrawl: 'always' })
    expect(target).toEqual({ maxAgeHours: 0 })
  })

  it('keeps -1 (cache only) distinct from an unset value', () => {
    const target: Record<string, unknown> = {}
    applyFreshness(target, { maxAgeHours: -1 })
    expect(target).toEqual({ maxAgeHours: -1 })
  })
})

describe('resolveCategory', () => {
  it('remaps retired categories onto their current equivalents', () => {
    expect(resolveCategory('research_paper')).toBe('publication')
    expect(resolveCategory('news_article')).toBe('news')
    expect(resolveCategory('personal_site')).toBe('personal site')
    expect(resolveCategory('linkedin profile')).toBe('people')
  })
})

describe('exa_search request body', () => {
  it('nests content options under contents, which /search requires', () => {
    const body = searchBody({ text: true, highlights: true, summary: true })
    expect(body.contents).toEqual({ text: true, highlights: true, summary: true })
    expect(body.text).toBeUndefined()
  })

  it('rejects a malformed outputSchema instead of sending it', () => {
    expect(() => searchBody({ outputSchema: '{not json' })).toThrow(/Invalid outputSchema/)
  })
})

describe('exa_get_contents request body', () => {
  const body = (params: Record<string, unknown>) =>
    getContentsTool.request.body?.({ apiKey: API_KEY, ...params } as never) as Record<string, any>

  it('places content options at the top level, unlike /search', () => {
    const result = body({ urls: 'https://a.com', text: true, highlights: true })
    expect(result.text).toBe(true)
    expect(result.highlights).toBe(true)
    expect(result.contents).toBeUndefined()
  })

  it('rejects both selectors, which Exa 400s on', () => {
    expect(() => body({ urls: 'https://a.com', ids: 'id-1' })).toThrow(/not both/)
  })

  it('omits untouched (null) content options but keeps an explicit false or 0', () => {
    const untouched = body({ urls: 'https://a.com', text: null, highlights: null, subpages: null })
    expect(untouched).not.toHaveProperty('text')
    expect(untouched).not.toHaveProperty('highlights')
    expect(untouched).not.toHaveProperty('subpages')

    const explicit = body({ urls: 'https://a.com', text: false, highlights: false, subpages: 0 })
    expect(explicit).toMatchObject({ text: false, highlights: false, subpages: 0 })
  })
})

describe('exa_search Lite', () => {
  it('sends only the parameters Lite accepts', () => {
    const body = searchBody({
      type: 'lite',
      numResults: 5,
      includeDomains: 'a.com',
      text: true,
      highlights: true,
      summary: true,
      summaryQuery: 'pricing',
      subpages: 2,
      subpageTarget: 'docs',
      extrasLinks: 3,
      maxAgeHours: 24,
      livecrawlTimeout: 5000,
      startCrawlDate: '2024-01-01',
      outputSchema: { type: 'object', properties: {} },
      systemPrompt: 'be brief',
    })
    expect(body).toEqual({
      query: 'q',
      type: 'lite',
      numResults: 5,
      includeDomains: ['a.com'],
      contents: { text: true, highlights: true },
    })
  })
})

describe('exa block', () => {
  it('routes the retired research operation to the agent tool', () => {
    expect(ExaBlock.tools.config?.tool?.({ operation: 'exa_research' })).toBe('exa_agent')
  })

  it('carries a saved research model over to an agent effort level', () => {
    const params = ExaBlock.tools.config?.params?.({
      operation: 'exa_research',
      model: 'exa-research-pro',
    }) as Record<string, unknown>
    expect(params.effort).toBe('high')
  })

  it('coerces maxAgeHours of 0 rather than dropping it as falsy', () => {
    const params = ExaBlock.tools.config?.params?.({
      operation: 'exa_search',
      maxAgeHours: '0',
    }) as Record<string, unknown>
    expect(params.maxAgeHours).toBe(0)
  })
})

describe('exa_agent terminal statuses', () => {
  const settle = (status: string, stopReason: string | null = null) =>
    agentTool.postProcess?.(
      {
        success: true,
        output: { runId: 'agent_run_1', status, stopReason, text: '', structured: { a: 1 } },
      } as never,
      { apiKey: API_KEY, query: 'q' } as never,
      {} as never
    )

  it('reports a run that is already failed on creation as a failure', async () => {
    const result = await settle('failed', 'error')
    expect(result?.success).toBe(false)
    expect(result?.error).toMatch(/failed: error/)
  })

  it("surfaces Exa's error message for a failed run", async () => {
    const response = new Response(
      JSON.stringify({
        id: 'agent_run_1',
        status: 'failed',
        stopReason: 'error',
        error: { type: 'INVALID_REQUEST', code: 'INVALID_OUTPUT_SCHEMA', message: 'Bad schema' },
      })
    )
    const created = await agentTool.transformResponse?.(response, { apiKey: API_KEY, query: 'q' })
    if (!created) throw new Error('exa_agent has no transformResponse')
    const result = await agentTool.postProcess?.(
      created,
      { apiKey: API_KEY, query: 'q' } as never,
      {} as never
    )
    expect(result?.success).toBe(false)
    expect(result?.error).toBe('Exa agent run failed: Bad schema')
  })

  it('reports a cancelled run as a failure', async () => {
    const result = await settle('cancelled')
    expect(result?.success).toBe(false)
    expect(result?.error).toMatch(/cancelled/)
  })

  it('emits the retired research output shape so saved references still resolve', async () => {
    const result = await agentTool.postProcess?.(
      {
        success: true,
        output: { runId: 'agent_run_1', status: 'completed', text: 'the answer' },
      } as never,
      { apiKey: API_KEY, query: 'q' } as never,
      {} as never
    )
    expect(result?.output.research).toEqual([
      { title: 'Research Complete', url: '', summary: 'the answer', text: 'the answer', score: 1 },
    ])
  })
})
