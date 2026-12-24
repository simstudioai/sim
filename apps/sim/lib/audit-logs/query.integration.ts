import { generateId } from '@sim/utils/id'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

async function loadRuntime() {
  const [{ db }, { auditLog }, { eq, inArray, sql }, query, { auditLogsSource }] =
    await Promise.all([
      import('@sim/db'),
      import('@sim/db/schema'),
      import('drizzle-orm'),
      import('@/lib/audit-logs/query'),
      import('@/ee/data-drains/lib/sources/audit-logs'),
    ])
  return { db, auditLog, eq, inArray, sql, query, auditLogsSource }
}

describe('Audit pagination and drain tenant coverage in PostgreSQL', () => {
  let runtime: Awaited<ReturnType<typeof loadRuntime>>
  const prefix = generateId()
  const organizationId = generateId()
  const ids = ['a', 'b', 'c', 'other'].map((suffix) => `${prefix}-${suffix}`)

  beforeAll(async () => {
    runtime = await loadRuntime()
    await runtime.db.insert(runtime.auditLog).values(
      ids.map((id, index) => ({
        id,
        actorId: null,
        action: 'organization.updated',
        resourceType: 'organization',
        organizationId: index === 3 ? generateId() : organizationId,
        resourceId: index === 3 ? generateId() : organizationId,
        metadata:
          index === 0 ? { organizationId, fixture: 'x'.repeat(400) } : { fixture: 'x'.repeat(400) },
        createdAt: new Date('2026-01-01T12:00:00.123Z'),
      }))
    )
    for (const [index, id] of ids.entries()) {
      await runtime.db
        .update(runtime.auditLog)
        .set({
          createdAt: runtime.sql`timestamp '2026-01-01 12:00:00.123' + ${index + 1} * interval '100 microseconds'`,
        })
        .where(runtime.eq(runtime.auditLog.id, id))
    }
  }, 30_000)

  afterAll(async () => {
    if (runtime) {
      await runtime.db.delete(runtime.auditLog).where(runtime.inArray(runtime.auditLog.id, ids))
    }
  })

  it.each([
    { limit: 1, maxBytes: undefined, boundary: 'row limit', filters: {} },
    { limit: 10, maxBytes: 1000, boundary: 'byte limit', filters: {} },
    {
      limit: 1,
      maxBytes: undefined,
      boundary: 'row limit with a filter',
      filters: { action: 'organization.updated' },
    },
    {
      limit: 10,
      maxBytes: 1000,
      boundary: 'byte limit with a filter',
      filters: { action: 'organization.updated' },
    },
  ])(
    'returns every event once across a $boundary within one PostgreSQL millisecond',
    async ({ limit, maxBytes, filters }) => {
      const seen: string[] = []
      let cursor: string | undefined
      for (let pageIndex = 0; pageIndex < ids.length + 1; pageIndex++) {
        const page = await runtime.query.queryAuditLogs(
          { organizationId, orgMemberIds: [], includeDeparted: true },
          filters,
          limit,
          cursor,
          maxBytes
        )
        if (maxBytes !== undefined) {
          expect(Buffer.byteLength(JSON.stringify(page.data), 'utf8')).toBeLessThanOrEqual(maxBytes)
          expect(page.truncated).toBe(false)
        }
        seen.push(...page.data.map((row) => row.id))
        if (!page.nextCursor) break
        cursor = page.nextCursor
      }
      expect(seen).toHaveLength(3)
      expect(new Set(seen)).toEqual(new Set(ids.slice(0, 3)))
    }
  )

  it('drains all events stored with the organization and excludes the other tenant', async () => {
    const seen: string[] = []
    for await (const page of runtime.auditLogsSource.pages({
      organizationId,
      cursor: null,
      chunkSize: 1,
      signal: new AbortController().signal,
    })) {
      seen.push(...page.map((row) => row.id))
    }
    expect(new Set(seen)).toEqual(new Set(ids.slice(0, 3)))
    expect(seen).toHaveLength(3)
  })
})
