import { describe, expect, it } from 'vitest'
import { replyReviewThreadTool } from '@/tools/github/reply_review_thread'
import type { ReplyReviewThreadParams } from '@/tools/github/types'

const BASE_PARAMS: ReplyReviewThreadParams = {
  threadId: 'PRRT_1',
  body: 'Fixed in the follow-up commit.',
  apiKey: 'ghp_test',
}

describe('github_reply_review_thread', () => {
  it('refuses an empty reply body', () => {
    expect(() => replyReviewThreadTool.request.body!({ ...BASE_PARAMS, body: '   ' })).toThrow(
      /body must not be empty/
    )
  })

  it('fails on a GraphQL error payload delivered with HTTP 200', async () => {
    const response = Response.json({
      data: { addPullRequestReviewThreadReply: null },
      errors: [{ message: 'Could not resolve to a node with the global id' }],
    })

    await expect(replyReviewThreadTool.transformResponse!(response, BASE_PARAMS)).rejects.toThrow(
      /Could not resolve to a node/
    )
  })
})
