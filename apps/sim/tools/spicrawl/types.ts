import type { ToolResponse } from '@/tools/types'

interface SpicrawlAuthParams {
  accessToken: string
}

export interface SpicrawlScrapeParams extends SpicrawlAuthParams {
  url: string
  jsRender?: boolean
  fullPage?: boolean
}

export interface SpicrawlMapParams extends SpicrawlAuthParams {
  url: string
  limit?: number
  includePaths?: string[] | string
  excludePaths?: string[] | string
}

export interface SpicrawlCrawlParams extends SpicrawlMapParams {
  maxDepth?: number
  jsRender?: boolean
  fullPage?: boolean
}

export interface SpicrawlCrawlPage {
  url: string
  depth: number
  statusCode: number | null
  markdown: string
  title: string | null
  description: string | null
}

export interface SpicrawlScrapeResponse extends ToolResponse {
  output: {
    markdown: string
    url: string
    finalUrl: string | null
    statusCode: number
    truncated: boolean
    creditsUsed: number
    warnings: string[]
  }
}

export interface SpicrawlMapResponse extends ToolResponse {
  output: {
    links: string[]
    total: number
    truncated: boolean
    complete: boolean
    creditsUsed: number
  }
}

export interface SpicrawlCrawlResponse extends ToolResponse {
  output: {
    crawlId: string
    status: string
    pages: SpicrawlCrawlPage[]
    failedCount: number
    truncated: boolean
    creditsUsed: number
    crawlError: string | null
  }
}
