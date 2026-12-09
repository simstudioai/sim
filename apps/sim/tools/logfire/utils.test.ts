import { describe, expect, it } from 'vitest'
import type { LogfireRegion } from '@/tools/logfire/types'
import {
  buildLogfireQueryBody,
  getLogfireBaseUrl,
  logfireHeaders,
  sqlContains,
  sqlLiteral,
} from '@/tools/logfire/utils'

const US_BASE = 'https://logfire-us.pydantic.dev'
const EU_BASE = 'https://logfire-eu.pydantic.dev'

/**
 * Build a synthetic read token for a region. Assembled from a template rather
 * than written out as a literal so no credential-shaped string sits in the
 * source; only the `pylf_v{n}_{region}_` prefix is meaningful to the code here.
 */
const readToken = (region: string, version = 1) => `pylf_v${version}_${region}_fixture`

const US_TOKEN = readToken('us')
const EU_TOKEN = readToken('eu')
const EU_TOKEN_V2 = readToken('eu', 2)
const UNKNOWN_REGION_TOKEN = readToken('apac')

describe('getLogfireBaseUrl', () => {
  it('prefers an explicit region over the token prefix', () => {
    expect(getLogfireBaseUrl(EU_TOKEN, 'us')).toBe(US_BASE)
    expect(getLogfireBaseUrl(US_TOKEN, 'eu')).toBe(EU_BASE)
  })

  it('reads the region from the token prefix when set to auto', () => {
    expect(getLogfireBaseUrl(EU_TOKEN, 'auto')).toBe(EU_BASE)
    expect(getLogfireBaseUrl(US_TOKEN, 'auto')).toBe(US_BASE)
    expect(getLogfireBaseUrl(EU_TOKEN_V2)).toBe(EU_BASE)
  })

  it('treats a token with no region prefix as US', () => {
    expect(getLogfireBaseUrl('legacy-token-without-region')).toBe(US_BASE)
    expect(getLogfireBaseUrl('')).toBe(US_BASE)
  })

  it('refuses to guess a host for a region it does not know', () => {
    expect(() => getLogfireBaseUrl(UNKNOWN_REGION_TOKEN)).toThrow(
      "Unrecognized Logfire token region 'apac'"
    )
  })

  it('rejects an explicit region outside the known set rather than building undefined/', () => {
    expect(() => getLogfireBaseUrl(US_TOKEN, 'apac' as unknown as LogfireRegion)).toThrow(
      "Unrecognized Logfire region 'apac'"
    )
  })

  it('lets a self-hosted host override both the region and the token prefix', () => {
    expect(getLogfireBaseUrl(EU_TOKEN, 'us', 'https://logfire.example.com')).toBe(
      'https://logfire.example.com'
    )
  })

  it('assumes HTTPS when the self-hosted host has no scheme', () => {
    expect(getLogfireBaseUrl('token', 'auto', 'logfire.example.com')).toBe(
      'https://logfire.example.com'
    )
  })

  it('strips trailing slashes so endpoint paths concatenate cleanly', () => {
    expect(getLogfireBaseUrl('token', 'auto', 'https://logfire.example.com///')).toBe(
      'https://logfire.example.com'
    )
  })

  it('preserves a sub-path for instances served under a prefix', () => {
    expect(getLogfireBaseUrl('token', 'auto', 'https://obs.example.com/logfire/')).toBe(
      'https://obs.example.com/logfire'
    )
  })

  it('ignores a blank host and falls back to region resolution', () => {
    expect(getLogfireBaseUrl(EU_TOKEN, 'auto', '   ')).toBe(EU_BASE)
    expect(getLogfireBaseUrl(EU_TOKEN, 'auto', undefined)).toBe(EU_BASE)
  })

  it('rejects a host carrying a query string or fragment that would swallow the path', () => {
    expect(() =>
      getLogfireBaseUrl('token', 'auto', 'https://logfire.example.com/?last=1h')
    ).toThrow('must not include a query string or fragment')
    expect(() => getLogfireBaseUrl('token', 'auto', 'https://logfire.example.com#panel')).toThrow(
      'must not include a query string or fragment'
    )
  })

  it('rejects userinfo, which would send the read token to another origin', () => {
    expect(() => getLogfireBaseUrl('token', 'auto', 'logfire.example.com@evil.com')).toThrow(
      'must not include credentials'
    )
  })
})

describe('logfireHeaders', () => {
  it('trims the token so a pasted value does not corrupt the bearer credential', () => {
    expect(logfireHeaders(`  ${US_TOKEN}\n`).Authorization).toBe(`Bearer ${US_TOKEN}`)
  })
})

describe('sqlLiteral', () => {
  it('escapes embedded single quotes so injected SQL stays a literal', () => {
    expect(sqlLiteral("o'brien")).toBe("'o''brien'")
    expect(sqlLiteral("' OR 1=1 --")).toBe("''' OR 1=1 --'")
  })
})

describe('sqlContains', () => {
  it('builds a case-insensitive literal substring match', () => {
    expect(sqlContains('message', 'Timeout')).toBe("contains(lower(message), 'timeout')")
  })

  it('keeps LIKE wildcards literal and escapes quotes', () => {
    expect(sqlContains('message', "100%'")).toBe("contains(lower(message), '100%''')")
  })
})

describe('buildLogfireQueryBody', () => {
  it('always sends sql, include_schema, and a min_timestamp floor', () => {
    expect(buildLogfireQueryBody({ sql: 'SELECT 1' })).toEqual({
      sql: 'SELECT 1',
      include_schema: true,
      min_timestamp: '2020-01-01T00:00:00Z',
    })
  })

  it('passes through a window that already carries an offset', () => {
    expect(
      buildLogfireQueryBody({
        sql: 'SELECT 1',
        minTimestamp: '2026-07-01T00:00:00Z',
        maxTimestamp: '2026-07-02T12:30:00+05:30',
        timezone: 'Europe/Paris',
      })
    ).toMatchObject({
      min_timestamp: '2026-07-01T00:00:00Z',
      max_timestamp: '2026-07-02T12:30:00+05:30',
      timezone: 'Europe/Paris',
    })
  })

  it('assumes UTC for a naive timestamp, which Logfire would otherwise reject', () => {
    expect(
      buildLogfireQueryBody({
        sql: 'SELECT 1',
        minTimestamp: '2026-07-01T00:00:00',
        maxTimestamp: '2026-07-02T00:00:00.123456',
      })
    ).toMatchObject({
      min_timestamp: '2026-07-01T00:00:00Z',
      max_timestamp: '2026-07-02T00:00:00.123456Z',
    })
  })

  it('widens a bare date to midnight UTC', () => {
    expect(buildLogfireQueryBody({ sql: 'SELECT 1', minTimestamp: '2026-07-01' })).toMatchObject({
      min_timestamp: '2026-07-01T00:00:00Z',
    })
  })

  it('preserves an hour-only UTC offset instead of appending a second designator', () => {
    expect(
      buildLogfireQueryBody({ sql: 'SELECT 1', minTimestamp: '2026-07-01T00:00:00+05' })
    ).toMatchObject({
      min_timestamp: '2026-07-01T00:00:00+05',
    })
  })

  it('clamps limit into the range Logfire accepts', () => {
    expect(buildLogfireQueryBody({ sql: 'SELECT 1', limit: 50 }).limit).toBe(50)
    expect(buildLogfireQueryBody({ sql: 'SELECT 1', limit: 99999 }).limit).toBe(10000)
    expect(buildLogfireQueryBody({ sql: 'SELECT 1', limit: 0 }).limit).toBe(1)
    expect(buildLogfireQueryBody({ sql: 'SELECT 1', limit: 12.7 }).limit).toBe(12)
  })

  it('accepts a numeric string limit, which agents calling the tool directly emit', () => {
    expect(buildLogfireQueryBody({ sql: 'SELECT 1', limit: '50' as never }).limit).toBe(50)
    expect(buildLogfireQueryBody({ sql: 'SELECT 1', limit: '99999' as never }).limit).toBe(10000)
  })
})
