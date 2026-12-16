/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { GitHubV3Block } from '@/blocks/blocks/github'

/** The executor sends the tool the saved values with the mapper's result laid over them. */
function toolParams(saved: Record<string, unknown>, context?: { operation: string }) {
  return { ...saved, ...GitHubV3Block.tools.config?.params?.(saved, context) }
}

describe('GitHubV3Block params', () => {
  it('does not send a new operation the values another operation left behind', () => {
    const params = toolParams({
      operation: 'github_create_commit_status',
      commit_sha: 'abc',
      status_state: 'success',
      state: 'closed',
      description: 'A gist description',
    })

    expect(params.state).toBe('success')
    expect(params.description).toBeUndefined()
  })

  it("keeps the model's arguments when the block field is blank", () => {
    const params = toolParams(
      { sha: 'abc', status_state: '', state: 'success', description: 'Passed' },
      { operation: 'github_create_commit_status' }
    )

    expect(params).toMatchObject({ state: 'success', description: 'Passed' })
  })

  it.each([
    ['[]', []],
    ['["bug", "p1"]', ['bug', 'p1']],
    ['["[triage]"]', ['[triage]']],
    ['[triage], bug', ['[triage]', 'bug']],
    [' , ', undefined],
  ])('clears the labels of an issue only for an explicit empty list: %j', (value, expected) => {
    expect(toolParams({ operation: 'github_update_issue', replace_labels: value }).labels).toEqual(
      expected
    )
  })

  it.each(['[1,2]', "['bug']", '["bug"', '[bug, p1]', '[triage]', "['a'], b", [{ name: 'bug' }]])(
    'refuses a malformed list instead of replacing the labels with its pieces: %j',
    (value) => {
      expect(() => toolParams({ operation: 'github_update_issue', replace_labels: value })).toThrow(
        'Invalid labels'
      )
    }
  )

  it('sends a sort with a PR comment direction, which GitHub otherwise ignores', () => {
    const saved = { operation: 'github_list_pr_comments', pr_comments_direction: 'desc' }

    expect(toolParams(saved)).toMatchObject({ sort: 'created', direction: 'desc' })
    expect(toolParams({ ...saved, pr_comments_sort: 'updated' }).sort).toBe('updated')
    expect(
      toolParams(
        { pr_comments_direction: 'desc', sort: 'updated' },
        { operation: 'github_list_pr_comments' }
      ).sort
    ).toBe('updated')
  })
})
