import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { offersOnlyServiceAccounts } from '@/lib/workflows/subblocks/credential-kind'
import { SlackV2Block } from '@/blocks/blocks/slack'
import { SLACK_WORKFLOW_OPERATIONS } from '@/blocks/blocks/slack-workflow-operations'
import metadata from '@/tools/generated/tool-metadata'
import type { ToolMetadata } from '@/tools/metadata'
import { buildSlackManifest, SLACK_CAPABILITIES } from '@/triggers/slack/capabilities'

const tools = metadata as Record<string, ToolMetadata>
const mapParams = SlackV2Block.tools.config!.params!

describe('Slack workflow operations in the existing block', () => {
  it('does not offer Canvas ownership for channels and clears stale access choices', () => {
    const field = SlackV2Block.subBlocks.find(({ id }) => id === 'slack_share_canvas_access_level')!
    const options = field.options
    if (typeof options !== 'function') throw new Error('Expected dynamic access options')
    for (const channels of ['["C1"]', ['C1'], '<Block.channels>']) {
      expect(
        options({ values: { slack_share_canvas_channel_ids: channels } }).map(({ id }) => id)
      ).toEqual(['read', 'write'])
    }
    for (const channels of ['', '[]', [], undefined]) {
      expect(
        options({ values: { slack_share_canvas_channel_ids: channels } }).map(({ id }) => id)
      ).toContain('owner')
    }
    expect(field.dependsOn).toEqual(['slack_share_canvas_channel_ids'])
  })

  it('maps JSON and numbers, preserves false and clears, and drops stale hidden fields', () => {
    expect(
      mapParams({
        operation: 'open_conversation',
        apiOAuthCredentialId: 'account',
        apiBotCredentialId: 'stale',
        slack_open_conversation_users: '["U1","U2"]',
        slack_open_conversation_return_im: false,
        slack_share_canvas_user_ids: 'invalid stale JSON',
      })
    ).toEqual({ credential: 'account', users: ['U1', 'U2'], return_im: false })
    expect(
      mapParams({
        operation: 'list_files',
        apiOAuthCredentialId: 'account',
        apiBotCredentialId: 'stale',
        slack_list_files_channel: 'C1',
        slack_list_files_count: '25',
      })
    ).toEqual({ credential: 'account', channel: 'C1', count: 25 })
    expect(
      mapParams({
        operation: 'edit_bookmark',
        apiBotCredentialId: 'bot',
        slack_edit_bookmark_channel_id: 'C1',
        slack_edit_bookmark_bookmark_id: 'Bk1',
        slack_edit_bookmark_emoji: '',
      })
    ).toEqual({ credential: 'bot', channel_id: 'C1', bookmark_id: 'Bk1', emoji: '' })
    expect(() => mapParams({ operation: 'list_files', slack_list_files_count: 'many' })).toThrow()
    expect(() =>
      mapParams({
        operation: 'revoke_list_access',
        slack_revoke_list_access_user_ids: 'invalid JSON',
      })
    ).toThrow()
  })

  it("passes a Slack ID list's comma-separated form through for the tool to parse", () => {
    expect(
      mapParams({
        operation: 'get_team_dnd_info',
        apiBotCredentialId: 'bot',
        slack_get_team_dnd_info_users: 'U1,U2',
      })
    ).toEqual({ credential: 'bot', users: 'U1,U2' })
  })
})

describe('Slack custom-app permissions', () => {
  afterEach(resetEnvFlagsMock)

  /** The Sim app's scopes and the block read the flag once, when their modules load. */
  it.each([false, true])(
    "offers the Sim app only where it requests a tool's declared scopes (extended scopes: %s)",
    async (isSlackExtendedScopesEnabled) => {
      setEnvFlags({ isSlackExtendedScopesEnabled })
      vi.resetModules()
      const { getScopesForService } = await import('@/lib/oauth/utils')
      const { SlackV2Block: block } = await import('@/blocks/blocks/slack')
      const simAppScopes = new Set(getScopesForService('slack'))
      expect(simAppScopes.has('assistant:write')).toBe(isSlackExtendedScopesEnabled)

      const operations = block.subBlocks.find(({ id }) => id === 'operation')?.options
      const selectTool = block.tools.config?.tool
      if (!Array.isArray(operations) || !selectTool) throw new Error('Expected Slack operations')

      const mismatched = operations.filter(({ id: operation }) => {
        const oauth = tools[selectTool({ operation })]?.oauth
        if (!oauth?.requiredScopes) throw new Error(`${operation} declares no scope policy`)
        const needsCustomBot =
          oauth.credentialKind === 'service-account' ||
          oauth.requiredScopes.some((scope) => !simAppScopes.has(scope))
        const pickers = block.subBlocks.filter(
          ({ type, mode, condition }) =>
            type === 'oauth-input' &&
            mode === 'basic' &&
            evaluateSubBlockCondition(condition, { operation })
        )
        return (
          pickers.length !== 1 ||
          offersOnlyServiceAccounts(pickers[0], operation) !== needsCustomBot
        )
      })

      expect(mismatched.map(({ id }) => id)).toEqual([])
    }
  )

  it('requests every new bot capability by default without incompatible Assistant events', () => {
    expect(SLACK_CAPABILITIES.every(({ defaultChecked }) => defaultChecked)).toBe(true)
    const manifest = buildSlackManifest(
      new Set(
        SLACK_CAPABILITIES.filter(({ defaultChecked }) => defaultChecked).map(({ id }) => id)
      ),
      { appName: 'Test', webhookUrl: 'https://example.com/slack' }
    )
    const oauth = manifest.oauth_config as { scopes: { bot: string[]; user?: string[] } }
    for (const operation of SLACK_WORKFLOW_OPERATIONS.filter(({ auth }) => auth === 'bot')) {
      expect(oauth.scopes.bot).toEqual(
        expect.arrayContaining(tools[operation.tool].oauth!.requiredScopes!)
      )
    }
    expect(oauth.scopes.bot).not.toContain('search:read')
    expect(oauth.scopes.bot).not.toContain('users.profile:write')
    expect(oauth.scopes.bot).not.toContain('dnd:write')
    const settings = manifest.settings as { event_subscriptions: { bot_events: string[] } }
    expect(settings.event_subscriptions.bot_events).not.toContain('assistant_thread_started')
    expect(settings.event_subscriptions.bot_events).not.toContain(
      'assistant_thread_context_changed'
    )
  })
})
