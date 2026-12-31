import { beforeEach, describe, expect, it, vi } from 'vitest'

const { requestClickHouse } = vi.hoisted(() => ({ requestClickHouse: vi.fn() }))

vi.mock('@/lib/internal/clickhouse/client', () => ({ requestClickHouse }))

import { executeClickHouseQuery } from '@/lib/internal/clickhouse/sql'

const CONNECTION = {
  host: 'clickhouse.example.com',
  port: 8443,
  database: 'analytics',
  username: 'default',
  password: 'secret',
  secure: true,
} as const

async function sentStatement(query: string): Promise<string> {
  await executeClickHouseQuery(CONNECTION, query)
  return requestClickHouse.mock.calls[0][1]
}

describe('executeClickHouseQuery output format', () => {
  beforeEach(() => {
    requestClickHouse.mockReset().mockResolvedValue({ text: '' })
  })

  it('removes a long run of FORMAT clauses without stalling', async () => {
    const started = performance.now()
    expect(await sentStatement(`SELECT 1${' FORMAT CSV'.repeat(50_000)};`)).toBe(
      'SELECT 1\nFORMAT JSON'
    )
    expect(performance.now() - started).toBeLessThan(2000)
  })

  it.each([
    ['semicolons', `SELECT 1${';'.repeat(200_000)}x`],
    ['spaces', `SELECT 1${' '.repeat(200_000)}x`],
  ])('prepares a query holding a long run of %s without stalling', async (_name, query) => {
    const started = performance.now()
    expect(await sentStatement(query)).toBe(`${query}\nFORMAT JSON`)
    expect(performance.now() - started).toBeLessThan(1000)
  })
})
