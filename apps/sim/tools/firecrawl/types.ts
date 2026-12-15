import type { OutputProperty, ToolResponse } from '@/tools/types'

export interface FirecrawlEnrichParams {
  apiKey: string
  enrichmentType: 'work_email' | 'phone' | 'linkedin' | 'company' | 'company_domain'
  fullName?: string
  companyDomain?: string
  companyName?: string
  linkedinUrl?: string
  email?: string
}

export interface FirecrawlEnrichResponse extends ToolResponse {
  output: {
    email: string | null
    emailVerified: boolean
    emailDomainMatch: boolean | null
    phone: string | null
    linkedinUrl: string | null
    domain: string | null
    employeeCount: string | null
    description: string | null
    creditsUsed: number
    statusCode: number
  }
}

/**
 * Shared output property definitions for Firecrawl API responses.
 * Based on Firecrawl API documentation: https://docs.firecrawl.dev/api-reference
 *
 * API Response Reference:
 * - Scrape: https://docs.firecrawl.dev/api-reference/endpoint/scrape
 * - Crawl: https://docs.firecrawl.dev/api-reference/endpoint/crawl-get
 * - Search: https://docs.firecrawl.dev/api-reference/endpoint/search
 * - Map: https://docs.firecrawl.dev/api-reference/endpoint/map
 * - Extract: https://docs.firecrawl.dev/api-reference/endpoint/extract
 * - Agent: https://docs.firecrawl.dev/api-reference/endpoint/agent
 */

/**
 * Output definition for page metadata in scrape responses
 * Based on Firecrawl metadata object structure from POST /v2/scrape
 */
export const PAGE_METADATA_OUTPUT_PROPERTIES = {
  title: { type: 'string', description: 'Page title' },
  description: { type: 'string', description: 'Page meta description', optional: true },
  language: { type: 'string', description: 'Page language code (e.g., "en")', optional: true },
  sourceURL: { type: 'string', description: 'Original source URL that was scraped' },
  statusCode: { type: 'number', description: 'HTTP status code of the response' },
  keywords: { type: 'string', description: 'Page meta keywords', optional: true },
  robots: {
    type: 'string',
    description: 'Robots meta directive (e.g., "follow, index")',
    optional: true,
  },
  ogTitle: { type: 'string', description: 'Open Graph title', optional: true },
  ogDescription: { type: 'string', description: 'Open Graph description', optional: true },
  ogUrl: { type: 'string', description: 'Open Graph URL', optional: true },
  ogImage: { type: 'string', description: 'Open Graph image URL', optional: true },
  ogLocaleAlternate: {
    type: 'array',
    description: 'Alternate locale versions for Open Graph',
    optional: true,
    items: { type: 'string', description: 'Locale code' },
  },
  ogSiteName: { type: 'string', description: 'Open Graph site name', optional: true },
  error: { type: 'string', description: 'Error message if scrape failed', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete page metadata output definition
 */
export const PAGE_METADATA_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Page metadata including SEO and Open Graph information',
  properties: PAGE_METADATA_OUTPUT_PROPERTIES,
}

/**
 * Simplified metadata for crawl responses (subset of full metadata)
 * Based on crawl data[].metadata structure from GET /v2/crawl/{id}
 */
export const CRAWL_METADATA_OUTPUT_PROPERTIES = {
  title: { type: 'string', description: 'Page title' },
  description: { type: 'string', description: 'Page meta description', optional: true },
  language: { type: 'string', description: 'Page language code', optional: true },
  sourceURL: { type: 'string', description: 'Original source URL' },
  statusCode: { type: 'number', description: 'HTTP status code' },
  ogLocaleAlternate: {
    type: 'array',
    description: 'Alternate locale versions',
    optional: true,
    items: { type: 'string', description: 'Locale code' },
  },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete crawl metadata output definition
 */
export const CRAWL_METADATA_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Page metadata from crawl operation',
  properties: CRAWL_METADATA_OUTPUT_PROPERTIES,
}

/**
 * Search result metadata properties
 * Based on search data[].metadata structure from POST /v2/search
 */
export const SEARCH_METADATA_OUTPUT_PROPERTIES = {
  title: { type: 'string', description: 'Page title', optional: true },
  description: { type: 'string', description: 'Page meta description', optional: true },
  sourceURL: { type: 'string', description: 'Original source URL' },
  statusCode: { type: 'number', description: 'HTTP status code', optional: true },
  error: { type: 'string', description: 'Error message if scrape failed', optional: true },
} as const satisfies Record<string, OutputProperty>

/**
 * Complete search metadata output definition
 */
export const SEARCH_METADATA_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Metadata about the search result page',
  properties: SEARCH_METADATA_OUTPUT_PROPERTIES,
}

/**
 * Output properties for crawled page items
 * Based on GET /v2/crawl/{id} response data[] array items
 */
export const CRAWLED_PAGE_OUTPUT_PROPERTIES = {
  markdown: { type: 'string', description: 'Page content in markdown format' },
  html: { type: 'string', description: 'Processed HTML content of the page', optional: true },
  rawHtml: { type: 'string', description: 'Unprocessed raw HTML content', optional: true },
  links: {
    type: 'array',
    description: 'Array of links found on the page',
    optional: true,
    items: { type: 'string', description: 'URL found on the page' },
  },
  screenshot: {
    type: 'string',
    description: 'Screenshot URL (expires after 24 hours)',
    optional: true,
  },
  metadata: CRAWL_METADATA_OUTPUT,
} as const satisfies Record<string, OutputProperty>

/**
 * Output properties for search result items
 * Based on POST /v2/search response data[] array items
 */
export const SEARCH_RESULT_OUTPUT_PROPERTIES = {
  title: { type: 'string', description: 'Search result title from search engine' },
  description: {
    type: 'string',
    description: 'Search result description/snippet from search engine',
  },
  url: { type: 'string', description: 'URL of the search result' },
  markdown: {
    type: 'string',
    description:
      'Page content in markdown; returned only when scraping was requested via the hidden scrapeOptions input',
    optional: true,
  },
  html: {
    type: 'string',
    description:
      'Processed HTML content; returned only when "html" is among the scrape formats requested via the hidden scrapeOptions input',
    optional: true,
  },
  rawHtml: {
    type: 'string',
    description:
      'Unprocessed raw HTML; returned only when "rawHtml" is among the scrape formats requested via the hidden scrapeOptions input',
    optional: true,
  },
  links: {
    type: 'array',
    description:
      'Links found on the page; returned only when "links" is among the scrape formats requested via the hidden scrapeOptions input',
    optional: true,
    items: { type: 'string', description: 'URL found on the page' },
  },
  screenshot: {
    type: 'string',
    description:
      'Screenshot URL (expires after 24 hours); returned only when "screenshot" is among the scrape formats requested via the hidden scrapeOptions input',
    optional: true,
  },
  metadata: SEARCH_METADATA_OUTPUT,
} as const satisfies Record<string, OutputProperty>

/**
 * Complete search result output definition
 */
export const SEARCH_RESULT_OUTPUT: OutputProperty = {
  type: 'object',
  description: 'Search result item with optional scraped content',
  properties: SEARCH_RESULT_OUTPUT_PROPERTIES,
}

// Common types
interface LocationConfig {
  country?: string
  languages?: string[]
}

export type FirecrawlFormat =
  | string
  | {
      type: string
      prompt?: string
      schema?: Record<string, unknown>
      question?: string
      [key: string]: unknown
    }

export interface ScrapeOptions {
  formats?: FirecrawlFormat[]
  onlyMainContent?: boolean
  includeTags?: string[]
  excludeTags?: string[]
  maxAge?: number
  headers?: Record<string, string>
  waitFor?: number
  mobile?: boolean
  skipTlsVerification?: boolean
  timeout?: number
  parsers?: string[]
  actions?: Array<{
    type: string
    [key: string]: any
  }>
  location?: LocationConfig
  removeBase64Images?: boolean
  blockAds?: boolean
  proxy?: 'basic' | 'stealth' | 'auto'
  storeInCache?: boolean
}

export interface ScrapeParams {
  apiKey: string
  url: string
  scrapeOptions?: ScrapeOptions
  // Additional top-level scrape params
  onlyMainContent?: boolean
  formats?: FirecrawlFormat[]
  includeTags?: string[]
  excludeTags?: string[]
  maxAge?: number
  headers?: Record<string, string>
  waitFor?: number
  mobile?: boolean
  skipTlsVerification?: boolean
  timeout?: number
  parsers?: string[]
  actions?: Array<{
    type: string
    [key: string]: any
  }>
  location?: LocationConfig
  removeBase64Images?: boolean
  blockAds?: boolean
  proxy?: 'basic' | 'stealth' | 'auto'
  storeInCache?: boolean
  zeroDataRetention?: boolean
}

export interface SearchParams {
  apiKey: string
  query: string
  limit?: number
  sources?: ('web' | 'images' | 'news')[]
  categories?: ('github' | 'research' | 'pdf')[]
  tbs?: string
  location?: string
  country?: string
  timeout?: number
  ignoreInvalidURLs?: boolean
  scrapeOptions?: ScrapeOptions
}

export interface FirecrawlCrawlParams {
  apiKey: string
  url: string
  limit?: number
  /** Saved tool params can carry the raw field text, so a cleared field arrives as `''`. */
  maxDepth?: number | string
  formats?: FirecrawlFormat[]
  onlyMainContent?: boolean
  prompt?: string
  /** Raw field text like {@link maxDepth}: a cleared field arrives as `''`. */
  maxDiscoveryDepth?: number | string
  sitemap?: 'skip' | 'include'
  crawlEntireDomain?: boolean
  allowExternalLinks?: boolean
  allowSubdomains?: boolean
  ignoreQueryParameters?: boolean
  delay?: number
  maxConcurrency?: number
  excludePaths?: string[]
  includePaths?: string[]
  webhook?: {
    url: string
    headers?: Record<string, string>
    metadata?: Record<string, any>
    events?: ('completed' | 'page' | 'failed' | 'started')[]
  }
  scrapeOptions?: ScrapeOptions
  zeroDataRetention?: boolean
}

export interface MapParams {
  apiKey: string
  url: string
  search?: string
  sitemap?: 'skip' | 'include' | 'only'
  includeSubdomains?: boolean
  ignoreQueryParameters?: boolean
  limit?: number
  timeout?: number
  location?: LocationConfig
}

export interface ExtractParams {
  apiKey: string
  urls: string[]
  prompt?: string
  schema?: Record<string, any>
  enableWebSearch?: boolean
  ignoreSitemap?: boolean
  includeSubdomains?: boolean
  showSources?: boolean
  ignoreInvalidURLs?: boolean
  scrapeOptions?: ScrapeOptions
}

export interface AgentParams {
  apiKey: string
  prompt: string
  urls?: string[]
  schema?: Record<string, any>
  maxCredits?: number
  strictConstrainToURLs?: boolean
}

export interface ScrapeResponse extends ToolResponse {
  output: {
    markdown: string
    html?: string
    rawHtml?: string
    summary?: string
    links?: string[]
    screenshot?: string
    metadata: {
      title: string
      description?: string
      language?: string
      keywords?: string
      robots?: string
      ogTitle?: string
      ogDescription?: string
      ogUrl?: string
      ogImage?: string
      ogLocaleAlternate?: string[]
      ogSiteName?: string
      sourceURL: string
      statusCode: number
      error?: string
    }
    creditsUsed?: number
  }
}

export interface SearchResponse extends ToolResponse {
  output: {
    data: Array<{
      title: string
      description: string
      url: string
      markdown?: string
      html?: string
      rawHtml?: string
      links?: string[]
      screenshot?: string
      metadata: {
        title?: string
        description?: string
        sourceURL: string
        statusCode?: number
        error?: string
      }
    }>
    creditsUsed?: number
  }
}

/** Body of a Firecrawl async job poll; `data` holds the job's pages or its extracted object. */
export interface FirecrawlJobStatusBody<TData> {
  status?: string
  error?: string
  data?: TData
  total?: number
  completed?: number
  creditsUsed?: number
  expiresAt?: string
  sources?: string[]
}

export interface FirecrawlCrawlResponse extends ToolResponse {
  output: {
    jobId?: string
    pages: Array<{
      markdown: string
      html?: string
      rawHtml?: string
      links?: string[]
      screenshot?: string
      metadata: {
        title: string
        description?: string
        language?: string
        sourceURL: string
        statusCode: number
        ogLocaleAlternate?: string[]
      }
    }>
    total: number
    creditsUsed?: number
  }
}

export interface MapResponse extends ToolResponse {
  output: {
    success: boolean
    links: string[]
    creditsUsed?: number
  }
}

export interface ExtractResponse extends ToolResponse {
  output: {
    jobId: string
    success: boolean
    data: Record<string, any>
    creditsUsed?: number
  }
}

export interface AgentResponse extends ToolResponse {
  output: {
    jobId: string
    success: boolean
    status: string
    data: Record<string, any>
    creditsUsed?: number
    expiresAt?: string
    sources?: string[]
  }
}

export interface ParseParams {
  apiKey: string
  file: unknown
  formats?: FirecrawlFormat[]
  onlyMainContent?: boolean
  includeTags?: string[]
  excludeTags?: string[]
  timeout?: number
  parsers?: Array<{ type: string; mode?: string } | string>
  removeBase64Images?: boolean
  blockAds?: boolean
  proxy?: 'basic' | 'auto'
  zeroDataRetention?: boolean
}

export interface ParseResponse extends ToolResponse {
  output: {
    markdown: string
    summary?: string | null
    html?: string | null
    rawHtml?: string | null
    screenshot?: string | null
    links?: string[]
    metadata?: {
      title?: string | string[]
      description?: string | string[]
      language?: string | string[] | null
      sourceURL?: string
      url?: string
      keywords?: string | string[]
      statusCode?: number
      contentType?: string
      error?: string | null
    } | null
    warning?: string | null
  }
}

interface CrawledPage {
  markdown: string
  html?: string
  rawHtml?: string
  links?: string[]
  screenshot?: string
  metadata: {
    title: string
    description?: string
    language?: string
    sourceURL: string
    statusCode: number
    ogLocaleAlternate?: string[]
  }
}

export interface FirecrawlCrawlStatusParams {
  apiKey: string
  jobId: string
}

export interface FirecrawlCrawlStatusResponse extends ToolResponse {
  output: {
    status: string
    total: number
    completed: number
    creditsUsed: number
    expiresAt?: string | null
    next?: string | null
    pages: CrawledPage[]
  }
}

export interface FirecrawlCancelCrawlParams {
  apiKey: string
  jobId: string
}

export interface FirecrawlCancelCrawlResponse extends ToolResponse {
  output: {
    status: string
  }
}

export interface FirecrawlBatchScrapeParams {
  apiKey: string
  urls: string[] | string
  formats?: FirecrawlFormat[]
  onlyMainContent?: boolean
  maxConcurrency?: number
  ignoreInvalidURLs?: boolean
  scrapeOptions?: ScrapeOptions
  zeroDataRetention?: boolean
}

export interface FirecrawlBatchScrapeResponse extends ToolResponse {
  output: {
    jobId?: string
    invalidURLs?: string[]
    pages: CrawledPage[]
    total: number
    completed: number
    creditsUsed?: number
  }
}

export interface FirecrawlBatchScrapeStatusParams {
  apiKey: string
  jobId: string
}

export interface FirecrawlBatchScrapeStatusResponse extends ToolResponse {
  output: {
    status: string
    total: number
    completed: number
    creditsUsed: number
    expiresAt?: string | null
    next?: string | null
    pages: CrawledPage[]
  }
}

export interface FirecrawlExtractStatusParams {
  apiKey: string
  jobId: string
}

export interface FirecrawlExtractStatusResponse extends ToolResponse {
  output: {
    status: string
    data: Record<string, any> | unknown[]
    expiresAt?: string | null
    creditsUsed?: number | null
    tokensUsed?: number | null
  }
}

export interface FirecrawlCreditUsageParams {
  apiKey: string
}

export interface FirecrawlCreditUsageResponse extends ToolResponse {
  output: {
    remainingCredits: number | null
    planCredits?: number | null
    billingPeriodStart?: string | null
    billingPeriodEnd?: string | null
  }
}
