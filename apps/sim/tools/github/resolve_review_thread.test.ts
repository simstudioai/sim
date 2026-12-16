import { describe, expect, it } from 'vitest'
import { resolveReviewThreadTool } from '@/tools/github/resolve_review_thread'
import type { ResolveReviewThreadParams } from '@/tools/github/types'

const BASE_PARAMS: ResolveReviewThreadParams = { threadId: 'PRRT_1', apiKey: 'ghp_test' }

describe('github_resolve_review_thread', () => {
  it('fails on a GraphQL error payload delivered with HTTP 200', async () => {
    const response = Response.json({
      data: { resolveReviewThread: null },
      errors: [{ message: 'Must have write access to resolve' }],
    })

    await expect(resolveReviewThreadTool.transformResponse!(response, BASE_PARAMS)).rejects.toThrow(
      /Must have write access to resolve/
    )
  })
})
