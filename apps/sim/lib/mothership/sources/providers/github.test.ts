/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { MORE_COMMENTS_NOTE } from '@/lib/mothership/sources/content'
import { githubSource } from '@/lib/mothership/sources/providers/github'
import { GLOBAL_TENANT, type SourceSession } from '@/lib/mothership/sources/types'

const issue = {
  number: 1,
  title: 'Crash',
  state: 'open',
  html_url: 'https://github.com/acme/app/issues/1',
  updated_at: '2026-01-02T03:04:05Z',
}

/** An issue with this many comments, a page at a time as GitHub gives them. */
const sessionWith = (total: number): SourceSession => ({
  accessToken: 'token',
  tenant: GLOBAL_TENANT,
  call: async (toolId, params) => {
    if (toolId === 'github_get_issue') return { metadata: issue }
    const [size, page] = [Number(params.per_page), Number(params.page)]
    const length = Math.max(0, Math.min(size, total - (page - 1) * size))
    return {
      metadata: {
        comments: Array.from({ length }, () => ({ body: 'ok', user: { login: 'ada' } })),
      },
    }
  },
})

describe('githubSource.read', () => {
  it.each([
    [1000, false],
    [1001, true],
  ])('of an issue with %i comments says some were left out: %s', async (total, isCut) => {
    const document = await githubSource.read?.(sessionWith(total), {
      type: 'issue',
      externalId: 'acme/app#1',
      tenant: GLOBAL_TENANT,
    })
    expect(document?.content.match(/ada: ok/g)).toHaveLength(1000)
    expect(document?.content.endsWith(MORE_COMMENTS_NOTE)).toBe(isCut)
  })
})
