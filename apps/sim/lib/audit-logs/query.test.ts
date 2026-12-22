import { describe, expect, it } from 'vitest'
import { unorderedScopePart } from '@/lib/api/cursor-binding'
import { buildFilterConditions, decodeAuditLogCursor } from '@/lib/audit-logs/query'

interface MockCondition {
  values?: string[]
}

function asCondition(value: unknown): MockCondition {
  return value as MockCondition
}

/**
 * `resourceType` is a comma-separated set, and the v2 cursor scope fingerprints
 * the same list. The query and the scope must agree on the members, or either
 * two different result sets share one stamp or two spellings of one result set
 * get different stamps and page 2 is refused.
 */
describe('buildFilterConditions resourceType', () => {
  function resourceTypeCondition(resourceType: string): MockCondition {
    const conditions = buildFilterConditions({ resourceType })
    expect(conditions).toHaveLength(1)
    return asCondition(conditions[0])
  }

  it('filters identically however the caller orders, spaces, or repeats members', () => {
    const canonical = resourceTypeCondition('file,workflow')
    for (const spelling of ['workflow,file', 'file, workflow', ' workflow ,file,file']) {
      expect(resourceTypeCondition(spelling)).toEqual(canonical)
    }
  })

  it('agrees with the cursor scope on the member list', () => {
    for (const spelling of ['file,workflow', 'workflow, file', 'file,workflow,file']) {
      expect(asCondition(buildFilterConditions({ resourceType: spelling })[0]).values).toEqual(
        unorderedScopePart(spelling)!.split(',')
      )
      expect(unorderedScopePart(spelling)).toBe(unorderedScopePart('file,workflow'))
    }
  })
})

describe('decodeAuditLogCursor', () => {
  it.each([
    'not-base64',
    Buffer.from('{}').toString('base64'),
    Buffer.from(JSON.stringify({ createdAt: 'not-a-date', id: 'audit-1' })).toString('base64'),
    Buffer.from(JSON.stringify({ createdAt: '2026-01-01T00:00:00.000Z', id: 1 })).toString(
      'base64'
    ),
  ])('rejects malformed cursor %s', (cursor) => {
    expect(decodeAuditLogCursor(cursor)).toBeNull()
  })
})
