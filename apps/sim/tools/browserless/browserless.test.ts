import { jsonResponse } from '@sim/testing/helpers/http'
import { describe, expect, it } from 'vitest'
import { browserlessGetCrawlTool } from '@/tools/browserless/get_crawl'
import { browserlessListCrawlsTool } from '@/tools/browserless/list_crawls'
import { browserlessMapTool } from '@/tools/browserless/map'
import { browserlessSearchTool } from '@/tools/browserless/search'
import { browserlessSmartScrapeTool } from '@/tools/browserless/smart_scrape'
import { browserlessStartCrawlTool } from '@/tools/browserless/start_crawl'
import type { ToolConfig } from '@/tools/types'

const token = 'bl_secret_token'

const resolveUrl = <P>(tool: ToolConfig<P, never>, params: P): string =>
  typeof tool.request.url === 'string' ? tool.request.url : tool.request.url(params)

const resolveBody = <P>(tool: ToolConfig<P, never>, params: P): Record<string, unknown> => {
  const build = tool.request.body
  if (!build) throw new Error('tool has no body')
  return build(params) as Record<string, unknown>
}

describe('browserless request routing', () => {
  it('uses the San Francisco region when none is set', () => {
    const url = resolveUrl(browserlessSmartScrapeTool as never, {
      accessToken: token,
      url: 'https://example.com',
    })
    expect(url).toBe('https://production-sfo.browserless.io/smart-scrape')
  })

  it('uses the region saved with the credential', () => {
    const url = resolveUrl(browserlessMapTool as never, {
      accessToken: token,
      domain: 'ams',
      url: 'https://example.com',
    })
    expect(url).toBe('https://production-ams.browserless.io/map')
  })

  it('refuses an unknown region', () => {
    expect(() =>
      resolveUrl(browserlessSearchTool as never, {
        accessToken: token,
        domain: 'evil.example.com',
        query: 'x',
      })
    ).toThrow()
  })

  it('sends the token in the Authorization header and never in the URL or body', () => {
    const params = { accessToken: token, url: 'https://example.com', timeout: 30000 }
    const url = resolveUrl(browserlessSmartScrapeTool as never, params)
    const headers = browserlessSmartScrapeTool.request.headers(params as never)
    const body = JSON.stringify(resolveBody(browserlessSmartScrapeTool as never, params))

    expect(headers.Authorization).toBe(`Bearer ${token}`)
    expect(url).not.toContain(token)
    expect(url).toBe('https://production-sfo.browserless.io/smart-scrape?timeout=30000')
    expect(body).not.toContain(token)
  })

  it('refuses a crawl id that would leave /crawl/', () => {
    expect(() =>
      resolveUrl(browserlessGetCrawlTool as never, { accessToken: token, crawlId: '../scrapers' })
    ).toThrow()
  })

  it('reads a crawl page by id and skip', () => {
    const url = new URL(
      resolveUrl(browserlessGetCrawlTool as never, {
        accessToken: token,
        crawlId: ' abc123 ',
        skip: 20,
      })
    )
    expect(url.pathname).toBe('/crawl/abc123')
    expect(url.searchParams.get('skip')).toBe('20')
  })

  it('builds the crawl list query', () => {
    const url = new URL(
      resolveUrl(browserlessListCrawlsTool as never, {
        accessToken: token,
        limit: 5,
        status: 'completed',
      })
    )
    expect(url.pathname).toBe('/crawl')
    expect(url.searchParams.get('limit')).toBe('5')
    expect(url.searchParams.get('status')).toBe('completed')
  })
})

describe('browserless request bodies', () => {
  it('defaults smart scrape to markdown and adds json when a prompt is given', () => {
    expect(
      resolveBody(browserlessSmartScrapeTool as never, {
        accessToken: token,
        url: ' https://example.com ',
      })
    ).toEqual({ url: 'https://example.com', formats: ['markdown'] })

    const body = resolveBody(browserlessSmartScrapeTool as never, {
      accessToken: token,
      url: 'https://example.com',
      formats: 'markdown, links',
      jsonPrompt: 'plan names',
      country: 'DE',
      excludeTags: 'nav, .ads',
    })
    expect(body).toEqual({
      url: 'https://example.com',
      formats: ['markdown', 'links', 'json'],
      excludeTags: ['nav', '.ads'],
      location: { country: 'de' },
      jsonOptions: { prompt: 'plan names' },
    })
  })

  it('rejects an unknown smart scrape format', () => {
    expect(() =>
      resolveBody(browserlessSmartScrapeTool as never, {
        accessToken: token,
        url: 'https://example.com',
        formats: 'markdown, video',
      })
    ).toThrow('video')
  })

  it('nests search scrape formats under scrapeOptions', () => {
    expect(
      resolveBody(browserlessSearchTool as never, {
        accessToken: token,
        query: 'headless chrome',
        sources: 'web, news',
        scrapeFormats: 'markdown',
        limit: 3,
      })
    ).toEqual({
      query: 'headless chrome',
      limit: 3,
      sources: ['web', 'news'],
      scrapeOptions: { formats: ['markdown'] },
    })
  })

  it('builds a crawl body with paths and a webhook', () => {
    expect(
      resolveBody(browserlessStartCrawlTool as never, {
        accessToken: token,
        url: 'https://docs.example.com',
        limit: 50,
        includePaths: '/guides/.*',
        webhookUrl: 'https://hooks.example.com/crawl',
      })
    ).toEqual({
      url: 'https://docs.example.com',
      limit: 50,
      includePaths: ['/guides/.*'],
      webhook: { url: 'https://hooks.example.com/crawl' },
    })
  })

  it('keeps commas inside crawl path patterns', () => {
    const body = resolveBody(browserlessStartCrawlTool as never, {
      accessToken: token,
      url: 'https://docs.example.com',
      includePaths: '/docs/v{1,2}/.*\n/blog/.*',
      excludePaths: '/tag/(a,b)/.*',
    })
    expect(body.includePaths).toEqual(['/docs/v{1,2}/.*', '/blog/.*'])
    expect(body.excludePaths).toEqual(['/tag/(a,b)/.*'])
  })
})

describe('browserless responses', () => {
  it('maps a smart scrape result', async () => {
    const result = await browserlessSmartScrapeTool.transformResponse?.(
      jsonResponse({
        ok: true,
        statusCode: 200,
        strategy: 'http',
        content: '<h1>Hi</h1>',
        contentType: 'text/html',
        markdown: '# Hi',
        links: ['https://example.com/a', 3],
        metadata: { title: 'Hi', sourceURL: 'https://example.com', statusCode: 200 },
        units: 1,
      })
    )
    expect(result?.output).toMatchObject({
      ok: true,
      markdown: '# Hi',
      html: '<h1>Hi</h1>',
      links: ['https://example.com/a'],
      metadata: { title: 'Hi', statusCode: 200, description: null },
      units: 1,
    })
  })

  it('fails a smart scrape Browserless could not complete', async () => {
    await expect(
      browserlessSmartScrapeTool.transformResponse?.(
        jsonResponse({ ok: false, message: 'Blocked by the site', failureReason: 'blocked' })
      )
    ).rejects.toThrow('Blocked by the site')
  })

  it('treats a search with no results as an empty success', async () => {
    const result = await browserlessSearchTool.transformResponse?.(
      jsonResponse({ success: false, data: {}, errorCode: 'no_results' })
    )
    expect(result?.output).toEqual({
      web: [],
      news: [],
      images: [],
      totalResults: 0,
      errorCode: 'no_results',
    })
  })

  it('keeps screenshots on scraped search results', async () => {
    const result = await browserlessSearchTool.transformResponse?.(
      jsonResponse({
        success: true,
        data: { web: [{ title: 'A', url: 'https://example.com/a', screenshot: 'iVBORw0KGgo' }] },
        totalResults: 1,
      })
    )
    expect(result?.output.web[0]?.screenshot).toBe('iVBORw0KGgo')
  })

  it('maps map links and drops entries without a URL', async () => {
    const result = await browserlessMapTool.transformResponse?.(
      jsonResponse({
        success: true,
        links: [{ url: 'https://example.com/a', title: 'A' }, { title: 'no url' }],
        coverage: { timedOut: true },
      })
    )
    expect(result?.output).toEqual({
      links: [{ url: 'https://example.com/a', title: 'A', description: null }],
      count: 1,
      timedOut: true,
      warning: null,
    })
  })

  it('reads the next skip offset from a crawl page', async () => {
    const result = await browserlessGetCrawlTool.transformResponse?.(
      jsonResponse({
        status: 'in-progress',
        total: 40,
        completed: 20,
        failed: 0,
        expiresAt: null,
        next: 'https://production-sfo.browserless.io/crawl/abc?skip=20',
        data: [
          {
            status: 'completed',
            contentUrl: 'https://bucket.example.com/page.json',
            metadata: { title: 'Page', sourceURL: 'https://example.com/p', statusCode: 200 },
          },
        ],
      })
    )
    expect(result?.output).toMatchObject({
      status: 'in-progress',
      nextSkip: 20,
      pages: [{ status: 'completed', metadata: { title: 'Page', scrapedAt: null } }],
    })
  })

  it('requires a crawl id when starting a crawl', async () => {
    await expect(
      browserlessStartCrawlTool.transformResponse?.(
        jsonResponse({ success: false, error: 'bad url' })
      )
    ).rejects.toThrow('bad url')
  })
})
