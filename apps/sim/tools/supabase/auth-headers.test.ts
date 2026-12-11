import { describe, expect, it } from 'vitest'
import * as supabaseTools from '@/tools/supabase'
import type { ToolConfig } from '@/tools/types'

const LEGACY_SERVICE_ROLE_KEY = 'eyJhbGciOiJIUzI1NiJ9.eyJyb2xlIjoic2VydmljZV9yb2xlIn0.signature'

const toolsWithHeaders = Object.entries(supabaseTools as Record<string, ToolConfig>).filter(
  ([, tool]) => typeof tool?.request?.headers === 'function'
)

function headersFor(tool: ToolConfig, apiKey: string): Record<string, string> {
  return tool.request.headers({ apiKey, projectId: 'abcdefghijklmnopqrst' })
}

describe('Supabase request auth headers', () => {
  it('finds the Supabase tools that build request headers', () => {
    expect(toolsWithHeaders.length).toBeGreaterThan(20)
  })

  it.each(toolsWithHeaders)('%s sends sb_ keys only on apikey', (_name, tool) => {
    for (const apiKey of ['sb_secret_abc123', 'sb_publishable_abc123']) {
      const headers = headersFor(tool, apiKey)
      expect(headers.apikey).toBe(apiKey)
      expect(headers.Authorization).toBeUndefined()
    }
  })

  it.each(toolsWithHeaders)('%s keeps the Bearer copy for a legacy JWT key', (_name, tool) => {
    const headers = headersFor(tool, LEGACY_SERVICE_ROLE_KEY)
    expect(headers.apikey).toBe(LEGACY_SERVICE_ROLE_KEY)
    expect(headers.Authorization).toBe(`Bearer ${LEGACY_SERVICE_ROLE_KEY}`)
  })
})
