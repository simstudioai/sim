import { readListEntries, splitList } from '@/tools/shared/list'
import type { ToolConfig } from '@/tools/types'

export const SPICRAWL_API_BASE = 'https://api.spicrawl.com'

export const spicrawlOAuth = {
  required: true,
  provider: 'spicrawl',
  credentialKind: 'service-account',
} as const

export const spicrawlAuthParams = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Spicrawl API key resolved from the selected credential',
  },
} as const satisfies ToolConfig['params']

/** Optional page rendering controls shared by scrape and crawl. */
export const spicrawlRenderParams = {
  jsRender: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Always run the page JavaScript before reading it. When off, Spicrawl renders only if the plain fetch is not enough.',
  },
  fullPage: {
    type: 'boolean',
    required: false,
    visibility: 'user-or-llm',
    description:
      'Keep the whole page, including navigation and footer, instead of only the main content',
  },
} as const satisfies ToolConfig['params']

export function spicrawlHeaders(apiKey: string): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' }
}

/** Request fields for {@link spicrawlRenderParams}; anything left off keeps the API default. */
export function spicrawlRenderOptions(params: { jsRender?: boolean; fullPage?: boolean }) {
  return {
    ...(params.jsRender ? { js_render: true } : {}),
    ...(params.fullPage ? { main_content_only: false } : {}),
  }
}

/** Request fields that limit a map or a crawl to part of a site. */
export function spicrawlSiteOptions(params: {
  limit?: number
  includePaths?: string[] | string
  excludePaths?: string[] | string
}) {
  const includePaths = splitList(
    readListEntries(params.includePaths, 'Include paths must be a list or a JSON array')
  )
  const excludePaths = splitList(
    readListEntries(params.excludePaths, 'Exclude paths must be a list or a JSON array')
  )
  return {
    ...(params.limit ? { limit: Number(params.limit) } : {}),
    ...(includePaths.length ? { include_paths: includePaths } : {}),
    ...(excludePaths.length ? { exclude_paths: excludePaths } : {}),
  }
}
