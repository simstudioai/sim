import { describe, expect, it } from 'vitest'
import { logfireSearchRecordsTool } from '@/tools/logfire/search_records'
import type { LogfireSearchRecordsParams } from '@/tools/logfire/types'

const baseParams: LogfireSearchRecordsParams = { apiKey: 'test-read-token' }

const sqlFor = (params: LogfireSearchRecordsParams): string => {
  const body = logfireSearchRecordsTool.request.body?.(params) as Record<string, unknown>
  return String(body.sql)
}

describe('logfireSearchRecordsTool request', () => {
  it('omits WHERE entirely when no filters are supplied', () => {
    const sql = sqlFor(baseParams)
    expect(sql).not.toContain('WHERE')
    expect(sql).toContain('FROM records')
    expect(sql).toContain('ORDER BY start_timestamp DESC')
    expect(sql).toContain('level_name(level) AS level')
  })

  it('ANDs every supplied filter together', () => {
    const sql = sqlFor({
      ...baseParams,
      query: 'timeout',
      service: 'checkout-api',
      spanName: 'GET /orders',
      minLevel: 'error',
      exceptionsOnly: true,
    })

    expect(sql).toContain("contains(lower(message), 'timeout')")
    expect(sql).toContain("service_name = 'checkout-api'")
    expect(sql).toContain("span_name = 'GET /orders'")
    expect(sql).toContain("level >= 'error'")
    expect(sql).toContain('is_exception')
    expect(sql.match(/ AND /g)).toHaveLength(4)
  })

  it('ignores blank filter values', () => {
    expect(sqlFor({ ...baseParams, query: '   ', service: '' })).not.toContain('WHERE')
  })

  it('neutralizes SQL injection attempts in filter values', () => {
    const sql = sqlFor({ ...baseParams, service: "x' OR 1=1 --" })
    expect(sql).toContain("service_name = 'x'' OR 1=1 --'")
    expect(sql).not.toContain("'x' OR 1=1")
  })
})
