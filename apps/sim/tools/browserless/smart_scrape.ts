import { toStringOrNull } from '@sim/utils/coerce'
import { filterUndefined, toRecord } from '@sim/utils/object'
import type {
  BrowserlessSmartScrapeParams,
  BrowserlessSmartScrapeResponse,
} from '@/tools/browserless/types'
import {
  BROWSERLESS_AUTH_PARAMS,
  BROWSERLESS_OAUTH,
  BROWSERLESS_PAGE_METADATA_PROPERTIES,
  BROWSERLESS_REDIRECT_POLICY,
  browserlessHeaders,
  browserlessUrl,
  mapPageMetadata,
  parseJsonObject,
  readNumber,
  readStringArray,
  splitList,
  trimmed,
} from '@/tools/browserless/utils'
import type { ToolConfig } from '@/tools/types'

const SMART_SCRAPE_FORMATS = new Set([
  'markdown',
  'html',
  'rawHtml',
  'rawText',
  'links',
  'images',
  'screenshot',
  'pdf',
  'json',
  'summary',
])

function smartScrapeFormats(params: BrowserlessSmartScrapeParams): string[] {
  const formats = splitList(params.formats) ?? ['markdown']
  const unknown = formats.filter((format) => !SMART_SCRAPE_FORMATS.has(format))
  if (unknown.length > 0) {
    throw new Error(`Unsupported Browserless format: ${unknown.join(', ')}`)
  }
  const wantsJson = Boolean(trimmed(params.jsonPrompt) || params.jsonSchema)
  return wantsJson && !formats.includes('json') ? [...formats, 'json'] : formats
}

export const browserlessSmartScrapeTool: ToolConfig<
  BrowserlessSmartScrapeParams,
  BrowserlessSmartScrapeResponse
> = {
  id: 'browserless_smart_scrape',
  name: 'Browserless Smart Scrape',
  description:
    'Scrape a web page with Browserless. It tries a plain fetch first and moves to a real browser, proxies, and CAPTCHA solving only when a page needs them. Returns markdown, HTML, text, links, or structured JSON.',
  version: '1.0.0',
  effect: 'read',
  oauth: BROWSERLESS_OAUTH,
  params: {
    ...BROWSERLESS_AUTH_PARAMS,
    url: {
      type: 'string',
      required: true,
      visibility: 'user-or-llm',
      description: 'The page to scrape (e.g., "https://example.com/pricing")',
    },
    formats: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'Comma-separated output formats: markdown, html, rawHtml, rawText, links, images, screenshot, pdf, json, summary. Default: markdown',
    },
    onlyMainContent: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Drop navigation, headers, and footers. Default: true',
    },
    includeTags: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Comma-separated CSS selectors to keep (e.g., "article, .content")',
    },
    excludeTags: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Comma-separated CSS selectors to remove (e.g., "nav, .ads")',
    },
    waitFor: {
      type: 'number',
      required: false,
      visibility: 'user-only',
      description: 'Milliseconds to wait after the page loads before reading it',
    },
    proxy: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Proxy type to use: residential or datacenter',
    },
    country: {
      type: 'string',
      required: false,
      visibility: 'user-only',
      description: 'Two-letter country code to browse from (e.g., "us", "de")',
    },
    blockAds: {
      type: 'boolean',
      required: false,
      visibility: 'user-only',
      description: 'Block ads and trackers while loading the page',
    },
    jsonPrompt: {
      type: 'string',
      required: false,
      visibility: 'user-or-llm',
      description:
        'What to extract as JSON (e.g., "the plan names and monthly prices"). Adds the json format.',
    },
    jsonSchema: {
      type: 'json',
      required: false,
      visibility: 'user-or-llm',
      description: 'JSON Schema the extracted JSON should follow. Adds the json format.',
    },
    timeout: {
      type: 'number',
      required: false,
      visibility: 'user-only',
      description: 'Maximum milliseconds for the whole request',
    },
  },
  request: {
    url: (params) => {
      const url = browserlessUrl(params, '/smart-scrape')
      const timeout = readNumber(params.timeout)
      return timeout === null ? url : `${url}?timeout=${encodeURIComponent(String(timeout))}`
    },
    method: 'POST',
    headers: browserlessHeaders,
    redirectPolicy: () => BROWSERLESS_REDIRECT_POLICY,
    body: (params) => {
      const url = trimmed(params.url)
      if (!url) throw new Error('A URL is required')
      const jsonPrompt = trimmed(params.jsonPrompt)
      const jsonSchema = parseJsonObject(params.jsonSchema, 'JSON schema')
      const country = trimmed(params.country)
      return filterUndefined({
        url,
        formats: smartScrapeFormats(params),
        onlyMainContent: params.onlyMainContent,
        includeTags: splitList(params.includeTags),
        excludeTags: splitList(params.excludeTags),
        waitFor: readNumber(params.waitFor) ?? undefined,
        proxy: trimmed(params.proxy),
        location: country ? { country: country.toLowerCase() } : undefined,
        blockAds: params.blockAds,
        jsonOptions:
          jsonPrompt || jsonSchema
            ? filterUndefined({ prompt: jsonPrompt, schema: jsonSchema })
            : undefined,
      })
    },
  },
  transformResponse: async (response) => {
    const data = toRecord(await response.json())
    if (data.ok === false) {
      throw new Error(
        toStringOrNull(data.message) ??
          toStringOrNull(data.failureReason) ??
          'Browserless could not scrape this page'
      )
    }
    return {
      success: true,
      output: {
        ok: true,
        statusCode: readNumber(data.statusCode),
        strategy: toStringOrNull(data.strategy),
        content: toStringOrNull(data.content),
        contentType: toStringOrNull(data.contentType),
        markdown: toStringOrNull(data.markdown),
        html:
          toStringOrNull(data.html) ??
          (toStringOrNull(data.contentType)?.includes('html')
            ? toStringOrNull(data.content)
            : null),
        rawText: toStringOrNull(data.rawText),
        links: readStringArray(data.links),
        images: readStringArray(data.images),
        json: data.json ?? null,
        summary: toStringOrNull(data.summary),
        screenshot: toStringOrNull(data.screenshot),
        metadata: mapPageMetadata(data.metadata),
        message: toStringOrNull(data.message),
        failureReason: toStringOrNull(data.failureReason),
        retryable: typeof data.retryable === 'boolean' ? data.retryable : null,
        warning: toStringOrNull(data.warning),
        units: readNumber(data.units),
      },
    }
  },
  outputs: {
    ok: { type: 'boolean', description: 'Whether Browserless reached and read the page' },
    statusCode: { type: 'number', description: 'HTTP status of the page', nullable: true },
    strategy: {
      type: 'string',
      description: 'How the page was read (for example a plain fetch or a full browser)',
      nullable: true,
    },
    content: { type: 'string', description: 'Page content in its native type', nullable: true },
    contentType: { type: 'string', description: 'MIME type of the content', nullable: true },
    markdown: { type: 'string', description: 'Page content as markdown', nullable: true },
    html: { type: 'string', description: 'Cleaned page HTML', nullable: true },
    rawText: { type: 'string', description: 'Plain text of the page', nullable: true },
    links: { type: 'array', description: 'Links found on the page', items: { type: 'string' } },
    images: {
      type: 'array',
      description: 'Image URLs found on the page',
      items: { type: 'string' },
    },
    json: { type: 'json', description: 'Structured data extracted from the page', nullable: true },
    summary: { type: 'string', description: 'Summary of the page', nullable: true },
    screenshot: {
      type: 'string',
      description: 'Base64 screenshot when the screenshot format was requested',
      nullable: true,
    },
    metadata: {
      type: 'object',
      description: 'Page metadata',
      nullable: true,
      properties: BROWSERLESS_PAGE_METADATA_PROPERTIES,
    },
    message: { type: 'string', description: 'Message from Browserless, if any', nullable: true },
    failureReason: {
      type: 'string',
      description: 'Why the scrape failed, when it did',
      nullable: true,
    },
    retryable: {
      type: 'boolean',
      description: 'Whether retrying the scrape may succeed',
      nullable: true,
    },
    warning: { type: 'string', description: 'Warning from Browserless, if any', nullable: true },
    units: { type: 'number', description: 'Browserless units the request used', nullable: true },
  },
}
