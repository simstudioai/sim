import { toStringOrNull } from '@sim/utils/coerce'
import { toArray, toRecordOrNull } from '@sim/utils/object'
import type { HttpRedirectPolicy } from '@/lib/core/security/http-redirect-policy'
import type { BrowserlessPageMetadata } from '@/tools/browserless/types'
import { defineCredentialRegions } from '@/tools/shared/credential-regions'
import type { OutputProperty, ToolConfig } from '@/tools/types'

/**
 * Browserless Cloud regions and the host each one answers on. A token works in every region;
 * the region only picks where the browsers run. San Francisco is the default.
 * See https://docs.browserless.io
 */
export const BROWSERLESS_REGIONS = defineCredentialRegions({
  service: 'Browserless',
  noun: 'region',
  regions: {
    sfo: {
      origin: 'https://production-sfo.browserless.io',
      label: 'San Francisco (production-sfo)',
    },
    lon: { origin: 'https://production-lon.browserless.io', label: 'London (production-lon)' },
    ams: { origin: 'https://production-ams.browserless.io', label: 'Amsterdam (production-ams)' },
  },
  defaultRegion: 'sfo',
})

export const BROWSERLESS_AUTH_PARAMS = {
  accessToken: {
    type: 'string',
    required: true,
    visibility: 'hidden',
    description: 'Browserless API token resolved from the selected credential',
  },
  domain: BROWSERLESS_REGIONS.param,
} as const satisfies ToolConfig['params']

export const BROWSERLESS_OAUTH = {
  required: true,
  provider: 'browserless',
  credentialKind: 'service-account',
  authoritativeParams: ['domain'],
} as const

/** The token travels in the Authorization header, never in the URL, and never to another origin. */
export const BROWSERLESS_REDIRECT_POLICY = {
  mode: 'standard',
  sendCredentialsOnCrossOriginRedirect: false,
  sensitiveHeaders: ['authorization'],
} as const satisfies HttpRedirectPolicy

interface BrowserlessAuth {
  accessToken: string
  domain?: string
}

export function browserlessUrl(params: BrowserlessAuth, path: string): string {
  return `${BROWSERLESS_REGIONS.apiBase(params.domain)}${path}`
}

export function browserlessHeaders(params: BrowserlessAuth): Record<string, string> {
  return {
    Authorization: `Bearer ${params.accessToken}`,
    'Content-Type': 'application/json',
    Accept: 'application/json',
  }
}

/**
 * Splits a newline separated list into trimmed, non-empty entries. Used for regex
 * patterns, which can contain commas.
 */
export function splitLines(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item).trim()).filter(Boolean)
    return items.length > 0 ? items : undefined
  }
  if (typeof value !== 'string') return undefined
  const items = value
    .split('\n')
    .map((item) => item.trim())
    .filter(Boolean)
  return items.length > 0 ? items : undefined
}

/** Splits a comma or newline separated list into trimmed, non-empty entries. */
export function splitList(value: unknown): string[] | undefined {
  if (Array.isArray(value)) {
    const items = value.map((item) => String(item).trim()).filter(Boolean)
    return items.length > 0 ? items : undefined
  }
  if (typeof value !== 'string') return undefined
  const items = value
    .split(/[\n,]/)
    .map((item) => item.trim())
    .filter(Boolean)
  return items.length > 0 ? items : undefined
}

/** Reads an optional JSON object given as an object or a JSON string. */
export function parseJsonObject(
  value: unknown,
  label: string
): Record<string, unknown> | undefined {
  if (value === undefined || value === null || value === '') return undefined
  if (typeof value === 'object' && !Array.isArray(value)) return value as Record<string, unknown>
  if (typeof value === 'string') {
    let parsed: unknown
    try {
      parsed = JSON.parse(value)
    } catch {
      throw new Error(`${label} must be valid JSON`)
    }
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>
    }
  }
  throw new Error(`${label} must be a JSON object`)
}

export function trimmed(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const result = value.trim()
  return result.length > 0 ? result : undefined
}

export const BROWSERLESS_PAGE_METADATA_PROPERTIES = {
  title: { type: 'string', description: 'Page title', nullable: true, optional: true },
  description: { type: 'string', description: 'Meta description', nullable: true, optional: true },
  language: { type: 'string', description: 'Page language', nullable: true, optional: true },
  sourceURL: {
    type: 'string',
    description: 'URL that was fetched',
    nullable: true,
    optional: true,
  },
  statusCode: {
    type: 'number',
    description: 'HTTP status of the page',
    nullable: true,
    optional: true,
  },
} as const satisfies Record<string, OutputProperty>

export const BROWSERLESS_CRAWL_SUMMARY_PROPERTIES = {
  id: { type: 'string', description: 'Crawl ID' },
  url: { type: 'string', description: 'Starting URL' },
  status: {
    type: 'string',
    description: 'Crawl status: in-progress, completed, failed, or cancelled',
  },
  total: { type: 'number', description: 'Pages found so far' },
  completed: { type: 'number', description: 'Pages scraped so far' },
  createdAt: { type: 'string', description: 'When the crawl started', nullable: true },
  completedAt: { type: 'string', description: 'When the crawl finished', nullable: true },
} as const satisfies Record<string, OutputProperty>

export function readNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

export function readStringArray(value: unknown): string[] {
  return toArray(value).filter((item): item is string => typeof item === 'string')
}

export function mapPageMetadata(value: unknown): BrowserlessPageMetadata | null {
  const record = toRecordOrNull(value)
  if (!record) return null
  return {
    title: toStringOrNull(record.title),
    description: toStringOrNull(record.description),
    language: toStringOrNull(record.language),
    sourceURL: toStringOrNull(record.sourceURL),
    statusCode: readNumber(record.statusCode),
  }
}
