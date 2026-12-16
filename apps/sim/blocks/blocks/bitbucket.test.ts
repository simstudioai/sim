import { describe, expect, it } from 'vitest'
import { BitbucketBlock } from '@/blocks/blocks/bitbucket'

/**
 * On a tool call the model supplies args under the tool's param names (`refName`, `reviewerUuids`,
 * …) and the operation arrives only in `context`; the handler forwards `{ ...args, ...mapped }`.
 */
const toolCall = (operation: string, args: Record<string, unknown>): Record<string, unknown> => {
  const inputs = { workspaceSlug: 'ws', repoSlug: 'repo', ...args }
  return { ...inputs, ...BitbucketBlock.tools.config?.params?.(inputs, { operation }) }
}

describe('BitbucketBlock tool calls', () => {
  it('splits model reviewers and keeps closeSourceBranch on bitbucket_create_pull_request', () => {
    const mapped = toolCall('bitbucket_create_pull_request', {
      title: 'PR',
      sourceBranch: 'feature',
      reviewerUuids: '{a}, {b}',
      closeSourceBranch: true,
    })
    expect(mapped).toMatchObject({ reviewerUuids: ['{a}', '{b}'], closeSourceBranch: true })
  })
})
