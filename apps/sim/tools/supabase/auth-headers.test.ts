import { describe, expect, it } from 'vitest'
import * as supabaseTools from '@/tools/supabase'

type HeadersBuilder = (params: { apiKey: string; projectId: string }) => Record<string, string>

const LEGACY_SERVICE_ROLE_KEY = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.signature'

function headersBuilder(tool: unknown): HeadersBuilder | undefined {
  if (typeof tool !== 'object' || tool === null || !('request' in tool)) return undefined
  const { request } = tool
  if (typeof request !== 'object' || request === null || !('headers' in request)) return undefined
  return typeof request.headers === 'function' ? (request.headers as HeadersBuilder) : undefined
}

const toolsWithHeaders = Object.entries(supabaseTools).flatMap(([name, tool]) => {
  const buildHeaders = headersBuilder(tool)
  return buildHeaders ? [[name, buildHeaders] as const] : []
})

function headersFor(buildHeaders: HeadersBuilder, apiKey: string): Record<string, string> {
  return buildHeaders({ apiKey, projectId: 'abcdefghijklmnopqrst' })
}

describe('Supabase request auth headers', () => {
  it('finds the Supabase tools that build request headers', () => {
    expect(toolsWithHeaders.length).toBeGreaterThan(20)
  })

  it.each(toolsWithHeaders)('%s sends sb_ keys only on apikey', (_name, buildHeaders) => {
    for (const apiKey of ['sb_secret_abc123', 'sb_publishable_abc123']) {
      const headers = headersFor(buildHeaders, apiKey)
      expect(headers.apikey).toBe(apiKey)
      expect(headers.Authorization).toBeUndefined()
    }
  })

  it.each(toolsWithHeaders)(
    '%s keeps the Bearer copy for a legacy JWT key',
    (_name, buildHeaders) => {
      const headers = headersFor(buildHeaders, LEGACY_SERVICE_ROLE_KEY)
      expect(headers.apikey).toBe(LEGACY_SERVICE_ROLE_KEY)
      expect(headers.Authorization).toBe(`Bearer ${LEGACY_SERVICE_ROLE_KEY}`)
    }
  )
})
