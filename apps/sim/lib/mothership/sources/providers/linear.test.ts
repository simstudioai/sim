/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { MORE_COMMENTS_NOTE } from '@/lib/mothership/sources/content'
import { linearSource } from '@/lib/mothership/sources/providers/linear'
import { GLOBAL_TENANT, type SourceSession } from '@/lib/mothership/sources/types'

const issue = {
  id: 'issue-1',
  identifier: 'ENG-1',
  title: 'Crash',
  teamId: 'team-1',
  updatedAt: '2026-01-02T03:04:05Z',
}

/** An issue with this many comments, a page at a time as Linear gives them. */
const sessionWith = (total: number): SourceSession => ({
  accessToken: 'token',
  tenant: GLOBAL_TENANT,
  call: async (toolId, params) => {
    if (toolId === 'linear_get_issue') return { issue }
    const start = Number(params.after ?? 0)
    const end = Math.min(total, start + Number(params.first))
    return {
      comments: Array.from({ length: end - start }, () => ({ body: 'ok', user: { name: 'Ada' } })),
      pageInfo: { hasNextPage: end < total, endCursor: String(end) },
    }
  },
})

describe('linearSource.read', () => {
  it.each([
    [1000, false],
    [1001, true],
  ])('of an issue with %i comments says some were left out: %s', async (total, isCut) => {
    const document = await linearSource.read?.(sessionWith(total), {
      type: 'issue',
      externalId: issue.id,
      tenant: GLOBAL_TENANT,
    })
    expect(document?.content.match(/Ada: ok/g)).toHaveLength(1000)
    expect(document?.content.endsWith(MORE_COMMENTS_NOTE)).toBe(isCut)
  })
})
