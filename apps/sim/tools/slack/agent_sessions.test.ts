import { describe, expect, it } from 'vitest'
import { slackRenameAgentSessionV2Tool } from '@/tools/slack/rename_agent_session_v2'
import { slackSetAgentSessionStatusV2Tool } from '@/tools/slack/set_agent_session_status_v2'
import { slackSetSuggestedPromptsV2Tool } from '@/tools/slack/set_suggested_prompts_v2'
import type { ToolConfig } from '@/tools/types'

const AGENT_TOOLS = [slackSetAgentSessionStatusV2Tool, slackRenameAgentSessionV2Tool]

function requestOf(tool: ToolConfig) {
  if (!tool.request) throw new Error(`${tool.id} must use Slack's external HTTP API`)
  return tool.request
}

describe('Slack Agent Sessions tools', () => {
  it('requires custom bot credentials and chat:write for every operation', () => {
    for (const tool of AGENT_TOOLS) {
      expect(tool.oauth).toMatchObject({
        provider: 'slack',
        credentialKind: 'service-account',
      })
      expect(tool.oauth?.requiredScopes).toContain('chat:write')
      expect(requestOf(tool).url({})).toMatch(/^https:\/\/slack\.com\/api\//)
    }
    expect(slackSetAgentSessionStatusV2Tool.oauth?.requiredScopes).toContain('chat:write.customize')
  })

  it('sets Agent View prompts without requiring a thread timestamp', () => {
    expect(slackSetSuggestedPromptsV2Tool.oauth).toMatchObject({
      requiredScopes: ['assistant:write'],
      credentialKind: 'service-account',
    })
    const request = requestOf(slackSetSuggestedPromptsV2Tool)
    expect(
      request.body?.({
        accessToken: 'xoxb-token',
        authMethod: 'bot_token',
        botToken: '',
        channel: 'D1',
        prompts: '[{"title":"Summarize","message":"Summarize this conversation"}]',
        promptsTitle: 'Try one',
      })
    ).toEqual({
      channel_id: 'D1',
      prompts: [{ title: 'Summarize', message: 'Summarize this conversation' }],
      title: 'Try one',
    })
  })

  it('omits thread_ts for session channels, which Slack rejects it for', () => {
    const base = { accessToken: 'xoxb-token', authMethod: 'bot_token', botToken: '', channel: 'C1' }
    expect(
      requestOf(slackSetAgentSessionStatusV2Tool).body?.({ ...base, status: 'processing' })
    ).toEqual({ channel_id: 'C1', status: 'processing' })
    expect(requestOf(slackRenameAgentSessionV2Tool).body?.({ ...base, title: 'Trip' })).toEqual({
      channel_id: 'C1',
      title: 'Trip',
    })
  })
})
