import { describe, expect, it } from 'vitest'
import {
  assistantConnectedAccountTokenParam,
  projectAssistantConnectedAccountTool,
} from '@/lib/mothership/assistant/connected-account-tool'
import { getIssueV2Tool } from '@/tools/github/get_issue'

describe('GitHub Assistant connected-account adapter', () => {
  it('preserves Build tool configuration without mutating the registry', () => {
    const adapted = projectAssistantConnectedAccountTool(getIssueV2Tool)
    expect(adapted).not.toBe(getIssueV2Tool)
    expect(getIssueV2Tool.params.apiKey.required).toBe(true)
    expect(getIssueV2Tool.oauth).toMatchObject({ provider: 'github-token', required: false })
    expect(adapted.oauth).toMatchObject({
      required: true,
      provider: 'github-repositories',
      credentialKind: 'oauth',
    })
    expect(adapted.params.apiKey).toMatchObject({ visibility: 'hidden', required: false })
    expect(adapted.params.credentialId.required).toBe(true)
    expect(assistantConnectedAccountTokenParam(adapted)).toBe('apiKey')
  })
  it('does not turn unrelated API-key tools or GitLab admin sources into personal credentials', () => {
    const tool = { ...getIssueV2Tool, id: 'gitlab_get_project' }
    expect(projectAssistantConnectedAccountTool(tool)).toBe(tool)
    expect(assistantConnectedAccountTokenParam(tool)).toBeUndefined()
  })
})
