import type { ToolResponse } from '@/tools/types'

interface BrowserlessAuthParams {
  accessToken: string
  domain?: string
}

export interface BrowserlessPageMetadata {
  title: string | null
  description: string | null
  language: string | null
  sourceURL: string | null
  statusCode: number | null
}

export interface BrowserlessSmartScrapeParams extends BrowserlessAuthParams {
  url: string
  formats?: string[] | string
  onlyMainContent?: boolean
  includeTags?: string[] | string
  excludeTags?: string[] | string
  waitFor?: number
  proxy?: string
  country?: string
  blockAds?: boolean
  jsonPrompt?: string
  jsonSchema?: Record<string, unknown> | string
  timeout?: number
}

export interface BrowserlessSmartScrapeResponse extends ToolResponse {
  output: {
    ok: boolean
    statusCode: number | null
    strategy: string | null
    content: string | null
    contentType: string | null
    markdown: string | null
    html: string | null
    rawText: string | null
    links: string[]
    images: string[]
    json: unknown
    summary: string | null
    screenshot: string | null
    metadata: BrowserlessPageMetadata | null
    message: string | null
    failureReason: string | null
    retryable: boolean | null
    warning: string | null
    units: number | null
  }
}

export interface BrowserlessSearchParams extends BrowserlessAuthParams {
  query: string
  limit?: number
  sources?: string[] | string
  categories?: string[] | string
  tbs?: string
  lang?: string
  country?: string
  location?: string
  scrapeFormats?: string[] | string
  onlyMainContent?: boolean
  timeout?: number
}

export interface BrowserlessSearchResult {
  title: string | null
  url: string | null
  description: string | null
  position: number | null
  date: string | null
  imageUrl: string | null
  markdown: string | null
  html: string | null
  links: string[]
  screenshot: string | null
}

export interface BrowserlessSearchResponse extends ToolResponse {
  output: {
    web: BrowserlessSearchResult[]
    news: BrowserlessSearchResult[]
    images: BrowserlessSearchResult[]
    totalResults: number
    errorCode: string | null
  }
}

export interface BrowserlessMapParams extends BrowserlessAuthParams {
  url: string
  search?: string
  limit?: number
  sitemap?: string
  includeSubdomains?: boolean
  ignoreQueryParameters?: boolean
  timeout?: number
}

interface BrowserlessMapLink {
  url: string
  title: string | null
  description: string | null
}

export interface BrowserlessMapResponse extends ToolResponse {
  output: {
    links: BrowserlessMapLink[]
    count: number
    timedOut: boolean
    warning: string | null
  }
}

export interface BrowserlessStartCrawlParams extends BrowserlessAuthParams {
  url: string
  limit?: number
  maxDepth?: number
  includePaths?: string[] | string
  excludePaths?: string[] | string
  allowSubdomains?: boolean
  allowExternalLinks?: boolean
  sitemap?: string
  delay?: number
  scrapeFormats?: string[] | string
  onlyMainContent?: boolean
  webhookUrl?: string
}

export interface BrowserlessStartCrawlResponse extends ToolResponse {
  output: {
    id: string
    url: string | null
  }
}

export interface BrowserlessGetCrawlParams extends BrowserlessAuthParams {
  crawlId: string
  skip?: number
}

export interface BrowserlessCrawlPage {
  status: string | null
  contentUrl: string | null
  metadata: (BrowserlessPageMetadata & { scrapedAt: string | null; error: string | null }) | null
}

export interface BrowserlessGetCrawlResponse extends ToolResponse {
  output: {
    status: string
    total: number
    completed: number
    failed: number
    expiresAt: string | null
    nextSkip: number | null
    pages: BrowserlessCrawlPage[]
  }
}

export interface BrowserlessListCrawlsParams extends BrowserlessAuthParams {
  limit?: number
  cursor?: string
  status?: string
}

export interface BrowserlessCrawlSummary {
  id: string
  url: string
  status: string
  total: number
  completed: number
  createdAt: string | null
  completedAt: string | null
}

export interface BrowserlessListCrawlsResponse extends ToolResponse {
  output: {
    crawls: BrowserlessCrawlSummary[]
    nextCursor: string | null
  }
}
