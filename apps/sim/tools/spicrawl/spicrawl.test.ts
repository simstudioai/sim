/**
 * @vitest-environment node
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

const { mockFetch } = vi.hoisted(() => ({ mockFetch: vi.fn() }))

vi.mock('@/lib/core/network/outbound-fetch.server', () => ({ outboundFetch: mockFetch }))

import { MAX_DURABLE_LARGE_VALUE_BYTES } from '@/lib/execution/payloads/limits'
import { extractErrorMessage } from '@/tools/error-extractors'
import { spicrawlCrawlTool, spicrawlMapTool, spicrawlScrapeTool } from '@/tools/spicrawl'
import type { SpicrawlCrawlResponse } from '@/tools/spicrawl'

const params = { accessToken: 'spicrawl_test_key', url: ' https://example.com ' }

const body = (tool: { request: { body?: unknown } }, extra: Record<string, unknown> = {}) =>
  (tool.request.body as (value: unknown) => unknown)({ ...params, ...extra })

const transform = (response: Response) => {
  const run = spicrawlScrapeTool.transformResponse
  if (!run) throw new Error('Missing transformResponse')
  return run(response)
}

const poll = () => {
  const run = spicrawlCrawlTool.postProcess
  if (!run) throw new Error('Missing postProcess')
  return run(started, params, vi.fn())
}

const started: SpicrawlCrawlResponse = {
  success: true,
  output: {
    crawlId: 'crawl-1',
    status: 'running',
    pages: [],
    failedCount: 0,
    truncated: false,
    creditsUsed: 0,
    crawlError: null,
  },
}

const crawl = (status: string) =>
  Response.json({ status, counts: { failed: 1 }, truncated: false, credits_used: 3, error: null })

afterEach(() => {
  vi.useRealTimers()
  mockFetch.mockReset()
})

describe('Spicrawl request bodies', () => {
  it('asks for the markdown envelope and leaves rendering to the API by default', () => {
    expect(body(spicrawlScrapeTool)).toEqual({
      url: 'https://example.com',
      response_format: 'json',
    })
    expect(body(spicrawlScrapeTool, { jsRender: true, fullPage: true })).toMatchObject({
      js_render: true,
      main_content_only: false,
    })
  })

  it('splits path boxes on newlines as well as commas', () => {
    expect(
      body(spicrawlMapTool, {
        includePaths: '/docs/*\n/blog/*\r\n/help/*, /faq\n',
        excludePaths: ['/a\n/b'],
      })
    ).toMatchObject({
      include_paths: ['/docs/*', '/blog/*', '/help/*', '/faq'],
      exclude_paths: ['/a', '/b'],
    })
  })

  it('reads the string "false" as off and "true" as on', () => {
    for (const tool of [spicrawlScrapeTool, spicrawlCrawlTool]) {
      const off = JSON.stringify(body(tool, { jsRender: 'false', fullPage: 'false' }))
      expect(off).not.toContain('js_render')
      expect(off).not.toContain('main_content_only')
      const on = JSON.stringify(body(tool, { jsRender: 'true', fullPage: 'true' }))
      expect(on).toContain('"js_render":true')
      expect(on).toContain('"main_content_only":false')
    }
  })

  it('splits path patterns and always bounds a crawl', () => {
    expect(body(spicrawlMapTool, { includePaths: '/docs/*, /blog/*' })).toEqual({
      url: 'https://example.com',
      include_paths: ['/docs/*', '/blog/*'],
    })
    expect(body(spicrawlMapTool, { excludePaths: '["/a", "/b"]' })).toMatchObject({
      exclude_paths: ['/a', '/b'],
    })
    expect(body(spicrawlCrawlTool, { maxDepth: 0, excludePaths: ['/a'] })).toEqual({
      url: 'https://example.com',
      limit: 10,
      max_depth: 0,
      exclude_paths: ['/a'],
    })
  })
})

describe('Spicrawl responses', () => {
  const envelope = (status: number) =>
    Response.json({
      url: 'https://example.com',
      final_url: '',
      status,
      content: '# Title',
      truncated: false,
      credits: status === 200 ? 1 : 0,
      warnings: [],
    })

  it('does not return a blocked page as content', async () => {
    const ok = await transform(envelope(200))
    expect(ok).toMatchObject({ success: true, output: { markdown: '# Title', finalUrl: null } })

    const blocked = await transform(envelope(403))
    expect(blocked).toMatchObject({ success: false, output: { markdown: '', statusCode: 403 } })
  })

  it('reports the problem code and detail', () => {
    expect(
      extractErrorMessage(
        { status: 402, data: { code: 'ERR::LIMIT::QUOTA', detail: 'Out of credits' } },
        spicrawlScrapeTool.errorExtractor
      )
    ).toBe('ERR::LIMIT::QUOTA: Out of credits')
  })
})

describe('Spicrawl crawl polling', () => {
  it('follows the page cursor and drops pages the site refused', async () => {
    mockFetch
      .mockResolvedValueOnce(crawl('completed'))
      .mockResolvedValueOnce(
        Response.json({
          data: [{ url: 'https://example.com', depth: 0, target_status: 200, content: 'a' }],
          next_cursor: 'next',
        })
      )
      .mockResolvedValueOnce(
        Response.json({
          data: [{ url: 'https://example.com/gone', depth: 1, target_status: 404, content: 'b' }],
          next_cursor: null,
        })
      )

    const result = await poll()

    expect(result).toMatchObject({
      success: true,
      output: { pages: [{ markdown: 'a', title: null }], failedCount: 2, creditsUsed: 3 },
    })
    expect(mockFetch.mock.calls[2][0]).toBe(
      'https://api.spicrawl.com/v1/crawl/crawl-1/pages?status=done&cursor=next'
    )
  })

  it('fails when the site refused every page', async () => {
    mockFetch.mockResolvedValueOnce(crawl('completed')).mockResolvedValueOnce(
      Response.json({
        data: [{ url: 'https://example.com', depth: 0, target_status: 404, content: 'b' }],
        next_cursor: null,
      })
    )

    const result = await poll()

    expect(result).toMatchObject({ success: false, output: { pages: [], failedCount: 2 } })
    expect(result.error).toContain('returned no pages')
  })

  it('keeps the output under the stored value limit once escaped as JSON', async () => {
    // Each newline is one byte of content but two bytes of JSON.
    const content = '\n'.repeat(Math.floor(MAX_DURABLE_LARGE_VALUE_BYTES * 0.3))
    const page = (path: string) =>
      Response.json({
        data: [{ url: `https://example.com/${path}`, depth: 1, target_status: 200, content }],
        next_cursor: path === 'a' ? 'next' : null,
      })
    mockFetch
      .mockResolvedValueOnce(crawl('completed'))
      .mockResolvedValueOnce(page('a'))
      .mockResolvedValueOnce(page('b'))

    const result = await poll()

    expect(result).toMatchObject({ success: true, output: { truncated: true } })
    expect(result.output.pages).toHaveLength(1)
  })

  it('waits as long as the API asks before it retries', async () => {
    vi.useFakeTimers()
    mockFetch
      .mockResolvedValueOnce(new Response(null, { status: 429, headers: { 'Retry-After': '45' } }))
      .mockResolvedValueOnce(crawl('completed'))
      .mockResolvedValueOnce(Response.json({ data: [], next_cursor: null }))

    const result = poll()
    await vi.advanceTimersByTimeAsync(44_000)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1_000)

    expect(await result).toMatchObject({ success: true, output: { status: 'completed' } })
  })

  it('backs off, then gives up and cancels when the API stays down', async () => {
    vi.useFakeTimers()
    mockFetch.mockImplementation(async () => new Response(null, { status: 503 }))

    const result = poll()
    await vi.advanceTimersByTimeAsync(3_900)
    expect(mockFetch).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(120_000)

    expect((await result).error).toContain('temporarily unavailable')
    expect(mockFetch).toHaveBeenCalledTimes(6)
    expect(mockFetch.mock.calls[5][0]).toBe('https://api.spicrawl.com/v1/crawl/crawl-1/cancel')
  })

  it('cancels a running crawl it can no longer read', async () => {
    mockFetch
      .mockResolvedValueOnce(Response.json({ code: 'ERR::AUTH::REVOKED_KEY' }, { status: 401 }))
      .mockResolvedValueOnce(Response.json({}))

    const result = await poll()

    expect(result.success).toBe(false)
    expect(result.error).toContain('ERR::AUTH::REVOKED_KEY')
    expect(mockFetch.mock.calls[1][0]).toBe('https://api.spicrawl.com/v1/crawl/crawl-1/cancel')
  })
})
