/**
 * An optional field nobody set must not reach the provider on an update. Each case drives a block
 * the way a person does: dropped on the canvas, given an operation in the panel, the fields they
 * care about set, and every empty dropdown the panel shows filled as the panel fills it. The block
 * then runs through the serializer and its mapper to the request its tool sends. A dropdown filled
 * with its first option, or a switch holding a create default, would reach the provider on every
 * update. An empty field also reaches the mapper from a block saved while the editor still wrote
 * `advancedMode` and from an Agent tool call, and reaches the tool directly from a Copilot tool call:
 * it is not sent either.
 */
import { evaluateSubBlockCondition } from '@sim/workflow-code/catalog/canonical-index'
import { describe, expect, it, vi } from 'vitest'

vi.unmock('@/blocks/registry')
vi.unmock('@/tools/registry')

import { resolveDropdownFill } from '@/lib/workflows/subblocks/defaults'
import { getDependentResets } from '@/lib/workflows/subblocks/dependencies'
import { resolveSubBlockOptions } from '@/lib/workflows/subblocks/display'
import { getBlock } from '@/blocks/registry'
import { Serializer } from '@/serializer'
import { prepareBlockState } from '@/stores/workflows/prepare-block-state'
import type { BlockState } from '@/stores/workflows/workflow/types'
import { updateSecuritySignalStateTool } from '@/tools/datadog/update_security_signal_state'
import { cancelEventTool } from '@/tools/luma/cancel_event'
import { updateGuestStatusTool } from '@/tools/luma/update_guest_status'
import { isNonEmpty } from '@/tools/merge-params'
import { notionUpdateBlockTool } from '@/tools/notion/update_block'
import { spotifyUpdatePlaylistTool } from '@/tools/spotify/update_playlist'
import type { ToolConfig } from '@/tools/types'
import { getTool } from '@/tools/utils'

/** The block as the panel leaves it after choosing `operation` and setting `chosen`. */
function configureInPanel(
  type: string,
  operation: string,
  chosen: Record<string, unknown>
): BlockState {
  const config = getBlock(type)
  if (!config) throw new Error(`Unknown block ${type}`)
  const created = prepareBlockState({
    id: 'block',
    type,
    name: config.name,
    position: { x: 0, y: 0 },
  })
  const values: Record<string, unknown> = Object.fromEntries(
    Object.entries(created.subBlocks).map(([id, subBlock]) => [id, subBlock.value])
  )
  values.operation = operation
  for (const reset of getDependentResets(config.subBlocks, 'operation', values)) {
    values[reset.subBlockId] = reset.value
  }
  Object.assign(values, chosen)
  for (const subBlock of config.subBlocks) {
    if (subBlock.type !== 'dropdown' || subBlock.multiSelect || subBlock.id === 'operation')
      continue
    if (isNonEmpty(values[subBlock.id])) continue
    if (!evaluateSubBlockCondition(subBlock.condition, values)) continue
    const options = resolveSubBlockOptions(subBlock, values)
    const fill = resolveDropdownFill(subBlock, values, options.find((option) => !option.hidden)?.id)
    if (typeof fill === 'string') values[subBlock.id] = fill
  }
  return {
    ...created,
    subBlocks: Object.fromEntries(
      Object.entries(created.subBlocks).map(([id, subBlock]) => [
        id,
        { ...subBlock, value: (values[id] ?? null) as BlockState['subBlocks'][string]['value'] },
      ])
    ),
  }
}

/** The JSON body `tool` sends for `params`. */
function sentBody(tool: ToolConfig, params: Record<string, unknown>): Record<string, unknown> {
  const body = tool.request.body
  if (typeof body !== 'function') throw new Error(`${tool.id} sends no body`)
  const sent = body(params)
  if (typeof sent !== 'object' || sent === null || sent instanceof FormData) {
    throw new Error(`${tool.id} sends no JSON body`)
  }
  return structuredClone(sent)
}

/** The body the block's tool sends when the block runs. */
function requestBody(block: BlockState, tool: ToolConfig): Record<string, unknown> {
  const serialized = new Serializer().serializeWorkflow({ [block.id]: block }, [], {}, {}, false)
  const params = serialized.blocks[0].config.params
  const mapped = getBlock(block.type)?.tools.config?.params?.({ ...params }) ?? {}
  return sentBody(tool, { ...params, ...mapped })
}

/**
 * `block` with `emptied` fields cleared, as saved while the editor still wrote `advancedMode`: the
 * serializer then passes its empty advanced fields to the mapper instead of dropping them.
 */
function savedWithAdvancedMode(block: BlockState, emptied: string[]): BlockState {
  const subBlocks = { ...block.subBlocks }
  for (const id of emptied) subBlocks[id] = { ...subBlocks[id], value: null }
  return { ...block, advancedMode: true, subBlocks }
}

const GUEST = { eventId: 'evt-1', guestIdentifier: 'guest@example.com', status: 'declined' }
const CANCELLATION = { eventId: 'evt-1', cancellationToken: 'token' }
const NOTION_BLOCK = { blockId: 'block-id', block: '{"paragraph":{"color":"blue"}}' }

describe('an update leaves fields nobody set alone', () => {
  it.each([
    {
      field: 'Spotify playlist visibility and description',
      type: 'spotify',
      operation: 'spotify_update_playlist',
      chosen: { playlistId: 'playlist', newName: 'Renamed' },
      tool: spotifyUpdatePlaylistTool,
      sent: ['name', 'Renamed'],
      leftAlone: ['public', 'description'],
    },
    {
      field: 'Spotify playlist visibility and description left empty',
      type: 'spotify',
      operation: 'spotify_update_playlist',
      chosen: { playlistId: 'playlist', newName: 'Renamed', public: '', description: '' },
      tool: spotifyUpdatePlaylistTool,
      sent: ['name', 'Renamed'],
      leftAlone: ['public', 'description'],
    },
    {
      field: 'Datadog archive reason',
      type: 'datadog',
      operation: 'datadog_update_security_signal_state',
      chosen: { signalId: 'signal', signalState: 'archived' },
      tool: updateSecuritySignalStateTool,
      sent: ['data.attributes.state', 'archived'],
      leftAlone: ['data.attributes.archive_reason'],
    },
    {
      field: 'Luma guest notification and refund',
      type: 'luma',
      operation: 'update_guest_status',
      chosen: GUEST,
      tool: updateGuestStatusTool,
      sent: ['status', 'declined'],
      leftAlone: ['send_email', 'should_refund'],
    },
    {
      field: 'Notion archived flag left unchanged',
      type: 'notion',
      operation: 'notion_update_block',
      chosen: NOTION_BLOCK,
      tool: notionUpdateBlockTool,
      sent: ['paragraph.color', 'blue'],
      leftAlone: ['archived'],
    },
  ])('does not send the $field', ({ type, operation, chosen, tool, sent, leftAlone }) => {
    const body = requestBody(configureInPanel(type, operation, chosen), tool as ToolConfig)
    expect(body).toHaveProperty(sent[0], sent[1])
    for (const path of leftAlone) expect(body).not.toHaveProperty(path)
  })

  it.each([
    {
      field: 'Luma guest notification and refund',
      operation: 'update_guest_status',
      chosen: GUEST,
      emptied: ['sendEmail', 'shouldRefund'],
      tool: updateGuestStatusTool,
      leftAlone: ['send_email', 'should_refund'],
    },
  ])(
    'does not send the $field a saved advanced-mode block holds empty',
    ({ operation, chosen, emptied, tool, leftAlone }) => {
      const block = savedWithAdvancedMode(configureInPanel('luma', operation, chosen), emptied)
      const body = requestBody(block, tool as ToolConfig)
      for (const path of leftAlone) expect(body).not.toHaveProperty(path)
    }
  )

  it('keeps no refund on a Luma cancellation a saved advanced-mode block holds empty', () => {
    const block = savedWithAdvancedMode(configureInPanel('luma', 'cancel_event', CANCELLATION), [
      'shouldRefund',
    ])
    expect(requestBody(block, cancelEventTool as ToolConfig)).toHaveProperty('should_refund', false)
  })

  it('does not send a Notion archived flag the block mapper receives as null', () => {
    const args = { ...NOTION_BLOCK, archived: null }
    const mapped =
      getBlock('notion')?.tools.config?.params?.(
        { ...args },
        { operation: 'notion_update_block' }
      ) ?? {}
    const body = sentBody(notionUpdateBlockTool as ToolConfig, { ...args, ...mapped })
    expect(body).not.toHaveProperty('archived')
  })

  it.each([
    {
      field: 'Luma guest notification and refund',
      tool: updateGuestStatusTool,
      params: { apiKey: 'key', ...GUEST, sendEmail: null, shouldRefund: '' },
      leftAlone: ['send_email', 'should_refund'],
    },
    {
      field: 'Luma cancellation refund',
      tool: cancelEventTool,
      params: { apiKey: 'key', ...CANCELLATION, shouldRefund: null },
      leftAlone: ['should_refund'],
    },
    {
      field: 'Spotify playlist name',
      tool: spotifyUpdatePlaylistTool,
      params: { playlistId: 'playlist', name: null },
      leftAlone: ['name'],
    },
  ])(
    'does not send the $field a Copilot tool call passes empty, with no block mapper',
    ({ tool, params, leftAlone }) => {
      const body = sentBody(tool as ToolConfig, params)
      for (const path of leftAlone) expect(body).not.toHaveProperty(path)
    }
  )

  it.each([
    {
      field: 'Luma guest notification and refund',
      tool: updateGuestStatusTool,
      params: { apiKey: 'key', ...GUEST, sendEmail: 'false', shouldRefund: 'true' },
      expected: { send_email: false, should_refund: true },
    },
    {
      field: 'Luma cancellation refund',
      tool: cancelEventTool,
      params: { apiKey: 'key', ...CANCELLATION, shouldRefund: 'true' },
      expected: { should_refund: true },
    },
    {
      field: 'Notion archived flag',
      tool: notionUpdateBlockTool,
      params: { ...NOTION_BLOCK, archived: 'true' },
      expected: { archived: true },
    },
  ])(
    'sends the $field a Copilot tool call passes as a string, with no block mapper',
    ({ tool, params, expected }) => {
      expect(sentBody(tool as ToolConfig, params)).toMatchObject(expected)
    }
  )

  it('sends the Spotify visibility and description someone chose on an update', () => {
    const block = configureInPanel('spotify', 'spotify_update_playlist', {
      playlistId: 'playlist',
      public: false,
      description: 'Road trip',
    })
    expect(requestBody(block, spotifyUpdatePlaylistTool as ToolConfig)).toMatchObject({
      public: false,
      description: 'Road trip',
    })
  })

  it('sends the Luma notification and refund someone turned off on an update', () => {
    const block = configureInPanel('luma', 'update_guest_status', {
      ...GUEST,
      sendEmail: 'false',
      shouldRefund: 'false',
    })
    expect(requestBody(block, updateGuestStatusTool as ToolConfig)).toMatchObject({
      send_email: false,
      should_refund: false,
    })
  })

  it('sends the Notion restore someone chose on an update', () => {
    const block = configureInPanel('notion', 'notion_update_block', {
      ...NOTION_BLOCK,
      archived: 'false',
    })
    expect(requestBody(block, notionUpdateBlockTool as ToolConfig)).toHaveProperty(
      'archived',
      false
    )
  })

  it('still fills no refund on a Luma cancellation, where a paid event needs an explicit choice', () => {
    const block = configureInPanel('luma', 'cancel_event', CANCELLATION)
    expect(requestBody(block, cancelEventTool as ToolConfig)).toHaveProperty('should_refund', false)
  })
})

interface UpdateCase {
  tool: string
  block: string
  operation?: string
  /** The fields that name the record, plus any the provider needs on every update. */
  record: Record<string, unknown>
  /** What the request holds when nobody set another field. */
  unset?: Record<string, unknown>
  /** Values someone chose, an off, a zero or an empty list among them where the tool takes one. */
  chosen: Record<string, unknown>
  sent: Record<string, unknown>
  /** Arguments whose `null` clears the stored value, so a model's `null` is sent. */
  nullClears?: string[]
}

const SLIDE = { presentationId: 'deck' }
const POSTHOG = { region: 'us', projectId: '1' }
const RATE_LIMIT_RULE = {
  zoneId: 'zone',
  rulesetId: 'set',
  ruleId: 'rule',
  updateRateLimitAction: 'block',
  expression: 'true',
  characteristics: 'ip.src',
  period: '60',
  requestsPerPeriod: '10',
}

const UPDATES: UpdateCase[] = [
  {
    tool: 'apollo_opportunity_update',
    block: 'apollo',
    operation: 'opportunity_update',
    record: { opportunity_id: 'opp' },
    chosen: { amount: '0' },
    sent: { amount: '0' },
  },
  {
    tool: 'apollo_contact_bulk_update',
    block: 'apollo',
    operation: 'contact_bulk_update',
    record: { contact_attributes: '[{"id":"1"}]' },
    unset: { contact_attributes: [{ id: '1' }] },
    chosen: { async: false },
    sent: { async: false },
  },
  {
    tool: 'apollo_account_bulk_update',
    block: 'apollo',
    operation: 'account_bulk_update',
    record: { account_attributes: [{ id: '1', name: 'Acme' }] },
    unset: { account_attributes: [{ id: '1', name: 'Acme' }] },
    chosen: { async: false },
    sent: { async: false },
  },
  {
    tool: 'calcom_update_schedule',
    block: 'calcom',
    record: { scheduleId: '1' },
    chosen: { isDefault: false, name: 'Hours', availability: '[]' },
    sent: { isDefault: false, name: 'Hours', availability: [] },
  },
  {
    tool: 'circleback_update_action_item',
    block: 'circleback',
    operation: 'update_action_item',
    record: { actionItemId: '1' },
    chosen: { title: 'Call back' },
    sent: { title: 'Call back' },
    nullClears: ['assigneeProfileId'],
  },
  {
    tool: 'circleback_update_meeting',
    block: 'circleback',
    operation: 'update_meeting',
    record: { meetingId: '1' },
    chosen: { name: 'Kickoff' },
    sent: { name: 'Kickoff' },
  },
  {
    tool: 'clerk_update_organization',
    block: 'clerk',
    record: { organizationId: 'org' },
    chosen: { adminDeleteEnabled: false, maxAllowedMemberships: '0' },
    sent: { admin_delete_enabled: false, max_allowed_memberships: 0 },
  },
  {
    tool: 'clerk_update_user',
    block: 'clerk',
    record: { userId: 'user' },
    chosen: { firstName: 'Ada', publicMetadata: '{}' },
    sent: { first_name: 'Ada', public_metadata: {} },
  },
  {
    tool: 'cloudflare_update_access_application',
    block: 'cloudflare',
    operation: 'update_access_application',
    record: { accountId: 'account', appId: 'app', updateAppType: 'self_hosted' },
    unset: { type: 'self_hosted' },
    chosen: { accessApplicationSameSiteCookieAttribute: 'lax' },
    sent: { same_site_cookie_attribute: 'lax' },
  },
  {
    tool: 'cloudflare_update_dns_record',
    block: 'cloudflare',
    operation: 'update_dns_record',
    record: { zoneId: 'zone', recordId: 'record' },
    chosen: { updateRecordProxied: 'false', priority: '0', comment: 'Mail' },
    sent: { proxied: false, priority: 0, comment: 'Mail' },
  },
  {
    tool: 'cloudflare_update_rate_limit_rule',
    block: 'cloudflare',
    operation: 'update_rate_limit_rule',
    record: RATE_LIMIT_RULE,
    unset: {
      action: 'block',
      expression: 'true',
      ratelimit: { characteristics: ['ip.src'], period: 60, requests_per_period: 10 },
    },
    chosen: { updateRuleEnabled: 'false', description: 'Login' },
    sent: { enabled: false, description: 'Login' },
  },
  {
    tool: 'cloudflare_update_ruleset_rule',
    block: 'cloudflare',
    operation: 'update_ruleset_rule',
    record: {
      zoneId: 'zone',
      rulesetId: 'set',
      ruleId: 'rule',
      action: 'block',
      expression: 'true',
    },
    unset: { action: 'block', expression: 'true' },
    chosen: { updateRuleEnabled: 'false', description: 'Admin' },
    sent: { enabled: false, description: 'Admin' },
  },
  {
    tool: 'discord_update_role',
    block: 'discord',
    record: { botToken: 'token', serverId: '1', roleId: '2' },
    chosen: { color: '0', hoist: 'false' },
    sent: { color: 0, hoist: false },
  },
  {
    tool: 'github_update_gist',
    block: 'github',
    record: { gist_id: 'gist' },
    chosen: { description: 'Notes' },
    sent: { description: 'Notes' },
  },
  {
    tool: 'github_update_issue_v2',
    block: 'github_v2',
    operation: 'github_update_issue',
    record: { owner: 'o', repo: 'r', issue_number: '1' },
    chosen: { body: 'Steps', replace_labels: '[]' },
    sent: { body: 'Steps', labels: [] },
  },
  {
    tool: 'github_update_milestone_v2',
    block: 'github_v2',
    operation: 'github_update_milestone',
    record: { owner: 'o', repo: 'r', milestone_number: '1' },
    chosen: { due_on: '2027-01-01T00:00:00Z' },
    sent: { due_on: '2027-01-01T00:00:00Z' },
  },
  {
    tool: 'github_update_pr_v2',
    block: 'github_v2',
    operation: 'github_update_pr',
    record: { owner: 'o', repo: 'r', pullNumber: '1' },
    chosen: { body: 'Summary' },
    sent: { body: 'Summary' },
  },
  {
    tool: 'github_update_release_v2',
    block: 'github_v2',
    operation: 'github_update_release',
    record: { owner: 'o', repo: 'r', release_id: '1' },
    chosen: { update_release_draft: 'false', body: 'Fixes' },
    sent: { draft: false, body: 'Fixes' },
  },
  {
    tool: 'google_calendar_update',
    block: 'google_calendar',
    operation: 'update',
    record: { eventId: 'event' },
    chosen: { location: '', startDateTime: '2027-01-01' },
    sent: { location: '', start: { date: '2027-01-01' } },
  },
  {
    tool: 'google_calendar_update_calendar',
    block: 'google_calendar',
    operation: 'update_calendar',
    record: { calendarId: 'team' },
    chosen: { description: '' },
    sent: { description: '' },
  },
  {
    tool: 'google_drive_update',
    block: 'google_drive',
    operation: 'update',
    record: { updateFileSelector: 'file' },
    chosen: { description: '', starred: 'false' },
    sent: { description: '', starred: false },
  },
  {
    tool: 'google_slides_update_line_properties',
    block: 'google_slides',
    operation: 'update_line_properties',
    record: { ...SLIDE, linePropsObjectId: 'line', lineDashStyle: 'DOT' },
    unset: {
      requests: [
        {
          updateLineProperties: {
            objectId: 'line',
            lineProperties: { dashStyle: 'DOT' },
            fields: 'dashStyle',
          },
        },
      ],
    },
    chosen: { lineWeight: '2' },
    sent: {
      requests: [
        {
          updateLineProperties: {
            lineProperties: { weight: { magnitude: 2, unit: 'PT' } },
            fields: 'weight,dashStyle',
          },
        },
      ],
    },
  },
  {
    tool: 'google_slides_update_page_element_alt_text',
    block: 'google_slides',
    operation: 'update_page_element_alt_text',
    record: { ...SLIDE, altTextObjectId: 'image' },
    unset: { requests: [{ updatePageElementAltText: { objectId: 'image' } }] },
    chosen: { altTextTitle: '' },
    sent: { requests: [{ updatePageElementAltText: { title: '' } }] },
  },
  {
    tool: 'google_slides_update_text_style',
    block: 'google_slides',
    operation: 'update_text_style',
    record: { ...SLIDE, textObjectId: 'text', textFontFamily: 'Arial' },
    unset: {
      requests: [
        {
          updateTextStyle: {
            objectId: 'text',
            style: { fontFamily: 'Arial' },
            textRange: { type: 'ALL' },
            fields: 'fontFamily',
          },
        },
      ],
    },
    chosen: { textBold: false },
    sent: {
      requests: [{ updateTextStyle: { style: { bold: false }, fields: 'bold,fontFamily' } }],
    },
  },
  {
    tool: 'google_slides_update_video_properties',
    block: 'google_slides',
    operation: 'update_video_properties',
    record: { ...SLIDE, videoPropsObjectId: 'video', videoPropertiesJson: '{"start":5}' },
    unset: {
      requests: [
        {
          updateVideoProperties: {
            objectId: 'video',
            videoProperties: { start: 5 },
            fields: 'start',
          },
        },
      ],
    },
    chosen: { videoMute: false },
    sent: {
      requests: [{ updateVideoProperties: { videoProperties: { mute: false }, fields: 'mute' } }],
    },
  },
  {
    tool: 'google_tasks_update',
    block: 'google_tasks',
    operation: 'update',
    record: { taskId: 'task', status: 'completed' },
    unset: { status: 'completed' },
    chosen: { notes: '', title: 'Renew' },
    sent: { notes: '', title: 'Renew' },
    nullClears: ['due'],
  },
  {
    tool: 'grafana_update_annotation',
    block: 'grafana',
    record: { baseUrl: 'https://grafana.example.com', annotationId: '1' },
    chosen: { text: 'Deploy' },
    sent: { text: 'Deploy' },
  },
  {
    tool: 'grafana_update_contact_point',
    block: 'grafana',
    record: {
      baseUrl: 'https://grafana.example.com',
      contactPointUid: 'uid',
      contactPointNameNew: 'Ops',
      contactPointType: 'email',
      contactPointSettings: '{}',
    },
    unset: { name: 'Ops', type: 'email', settings: {} },
    chosen: { disableResolveMessage: false },
    sent: { disableResolveMessage: false },
  },
  {
    tool: 'incidentio_escalation_paths_update',
    block: 'incidentio',
    record: { id: 'path', name: 'Primary', path: [] },
    unset: { name: 'Primary', path: [] },
    chosen: { working_hours: [] },
    sent: { working_hours: [] },
  },
  {
    tool: 'knowledge_update_chunk',
    block: 'knowledge',
    operation: 'update_chunk',
    record: { knowledgeBaseSelector: 'kb', documentSelector: 'doc', chunkId: 'chunk' },
    unset: { knowledgeBaseId: 'kb', documentId: 'doc', chunkId: 'chunk' },
    chosen: { enabled: 'false' },
    sent: { enabled: false },
  },
  {
    tool: 'linq_edit_message',
    block: 'linq',
    operation: 'edit_message',
    record: { messageId: 'message', editText: 'Hi' },
    unset: { text: 'Hi' },
    chosen: { editPartIndex: '0' },
    sent: { part_index: 0 },
  },
  {
    tool: 'linq_update_chat',
    block: 'linq',
    operation: 'update_chat',
    record: { chatId: 'chat' },
    chosen: { displayName: 'Team' },
    sent: { display_name: 'Team' },
  },
  {
    tool: 'linq_update_contact_card',
    block: 'linq',
    operation: 'update_contact_card',
    record: { contactPhoneNumber: '+15550100' },
    chosen: { contactFirstName: 'Ada' },
    sent: { first_name: 'Ada' },
  },
  {
    tool: 'linq_update_webhook_subscription',
    block: 'linq',
    operation: 'update_webhook_subscription',
    record: { subscriptionId: 'sub' },
    chosen: { webhookEvents: 'message.sent', webhookIsActive: 'false' },
    sent: { subscribed_events: ['message.sent'], is_active: false },
  },
  {
    tool: 'microsoft_planner_update_task',
    block: 'microsoft_planner',
    operation: 'update_task',
    record: { updateTaskId: 'task', etag: 'W/"1"', title: 'Plan' },
    unset: { title: 'Plan' },
    chosen: { priority: '0', percentComplete: '0' },
    sent: { priority: 0, percentComplete: 0 },
  },
  {
    tool: 'microsoft_planner_update_task_details',
    block: 'microsoft_planner',
    operation: 'update_task_details',
    record: { updateTaskId: 'task', etag: 'W/"1"', previewType: 'checklist' },
    unset: { previewType: 'checklist' },
    chosen: { description: 'Steps' },
    sent: { description: 'Steps' },
  },
  {
    tool: 'posthog_update_cohort',
    block: 'posthog',
    record: { ...POSTHOG, cohortId: '1' },
    chosen: { isStatic: 'false', description: '' },
    sent: { is_static: false, description: '' },
  },
  {
    tool: 'posthog_update_event_definition',
    block: 'posthog',
    record: { ...POSTHOG, eventDefinitionId: '1' },
    chosen: { description: '' },
    sent: { description: '' },
  },
  {
    tool: 'posthog_update_experiment',
    block: 'posthog',
    record: { ...POSTHOG, experimentId: '1' },
    chosen: { archived: false, description: '' },
    sent: { archived: false, description: '' },
  },
  {
    tool: 'posthog_update_feature_flag',
    block: 'posthog',
    record: { ...POSTHOG, featureFlagId: '1' },
    chosen: { active: 'false', rolloutPercentage: '0' },
    sent: { active: false, rollout_percentage: 0 },
  },
  {
    tool: 'posthog_update_insight',
    block: 'posthog',
    record: { ...POSTHOG, insightId: '1' },
    chosen: { favorited: false, name: 'Funnel' },
    sent: { favorited: false, name: 'Funnel' },
  },
  {
    tool: 'posthog_update_property_definition',
    block: 'posthog',
    record: { ...POSTHOG, propertyDefinitionId: '1' },
    chosen: { description: '' },
    sent: { description: '' },
  },
  {
    tool: 'posthog_update_survey',
    block: 'posthog',
    record: { ...POSTHOG, surveyId: '1' },
    chosen: { archived: false, responsesLimit: '0' },
    sent: { archived: false, responses_limit: 0 },
  },
  {
    tool: 'resend_update_contact',
    block: 'resend',
    operation: 'update_contact',
    record: { contactId: 'contact' },
    chosen: { unsubscribed: 'false', firstName: '' },
    sent: { unsubscribed: false, first_name: '' },
  },
  {
    tool: 'salesforce_update_task',
    block: 'salesforce',
    operation: 'update_task',
    record: { taskId: '00T000000000001' },
    chosen: { subject: '', status: 'Completed' },
    sent: { Subject: null, Status: 'Completed' },
  },
  {
    tool: 'stripe_update_invoice',
    block: 'stripe',
    operation: 'update_invoice',
    record: { id: 'in_1' },
    unset: { body: '' },
    chosen: { auto_advance: 'false' },
    sent: { body: 'auto_advance=false' },
  },
  {
    tool: 'stripe_update_price',
    block: 'stripe',
    operation: 'update_price',
    record: { id: 'price_1' },
    unset: { body: '' },
    chosen: { active: 'false' },
    sent: { body: 'active=false' },
  },
  {
    tool: 'stripe_update_product',
    block: 'stripe',
    operation: 'update_product',
    record: { id: 'prod_1' },
    unset: { body: '' },
    chosen: { active: 'false' },
    sent: { body: 'active=false' },
  },
  {
    tool: 'stripe_update_subscription',
    block: 'stripe',
    operation: 'update_subscription',
    record: { id: 'sub_1' },
    unset: { body: '' },
    chosen: { cancel_at_period_end: 'false' },
    sent: { body: 'cancel_at_period_end=false' },
  },
  {
    tool: 'thrive_update_assignment',
    block: 'thrive',
    operation: 'update_assignment',
    record: { assignmentId: '1', audienceId: '2' },
    unset: { audienceId: '2' },
    chosen: { completionPeriod: '0', recurrence: '30' },
    sent: { completionPeriod: 0, recurrence: 30 },
  },
  {
    tool: 'thrive_update_user',
    block: 'thrive',
    operation: 'update_user',
    record: { ref: 'user' },
    chosen: { sso: false, firstName: 'Ada' },
    sent: { sso: false, firstName: 'Ada' },
  },
  {
    tool: 'uptimerobot_update_maintenance_window',
    block: 'uptimerobot',
    operation: 'update_maintenance_window',
    record: { maintenanceWindowId: '1' },
    chosen: { maintenanceInterval: 'weekly', maintenanceStatus: 'paused' },
    sent: { interval: 'weekly', status: 'paused' },
  },
  {
    tool: 'uptimerobot_update_psp',
    block: 'uptimerobot',
    operation: 'update_psp',
    record: { apiKey: 'key', pspId: '1' },
    unset: { apiKey: 'key', pspId: 1 },
    chosen: { hideUrlLinks: false, pspStatus: 'PAUSED' },
    sent: { hideUrlLinks: false, status: 'PAUSED' },
  },
]

/** What `toolId` sends for `params`: its JSON body, or an in-process tool's operation input. */
function sentBy(toolId: string, params: Record<string, unknown>): Record<string, unknown> {
  const tool = getTool(toolId)
  if (!tool) throw new Error(`Unknown tool ${toolId}`)
  return tool.operation
    ? structuredClone(tool.operation.input(params) as Record<string, unknown>)
    : sentBody(tool as ToolConfig, params)
}

/** The params `toolId` runs with when the block runs on the canvas. */
function canvasParams(toolId: string, block: BlockState): Record<string, unknown> {
  const serialized = new Serializer().serializeWorkflow({ [block.id]: block }, [], {}, {}, false)
  const { tool, params } = serialized.blocks[0].config
  if (tool !== toolId) throw new Error(`The block runs ${tool}, not ${toolId}`)
  return { ...params, ...getBlock(block.type)?.tools.config?.params?.({ ...params }) }
}

function configureUpdate(
  { tool, block, operation, record }: Pick<UpdateCase, 'tool' | 'block' | 'operation' | 'record'>,
  chosen = {}
): BlockState {
  return configureInPanel(block, operation ?? tool, { ...record, ...chosen })
}

/** `params` as a model sends them: every optional argument it did not use present as `null`. */
function withEmptyArguments(
  { tool, nullClears = [] }: UpdateCase,
  params: Record<string, unknown>
): Record<string, unknown> {
  const args: Record<string, unknown> = {}
  for (const [id, param] of Object.entries(getTool(tool)?.params ?? {})) {
    args[id] = params[id] ?? (param.required || nullClears.includes(id) ? undefined : null)
  }
  return args
}

describe('an update request holds only what someone set', () => {
  it.each(UPDATES)('$tool leaves out every field nobody set', (update) => {
    const block = configureUpdate(update)
    const expected = update.unset ?? {}
    expect(sentBy(update.tool, canvasParams(update.tool, block))).toEqual(expected)
    expect(
      sentBy(update.tool, canvasParams(update.tool, { ...block, advancedMode: true }))
    ).toEqual(expected)
  })

  it.each(UPDATES)('$tool leaves out arguments a model passes as null', (update) => {
    const args = withEmptyArguments(update, canvasParams(update.tool, configureUpdate(update)))
    const mapped = getBlock(update.block)?.tools.config?.params?.(
      { ...args },
      { operation: update.operation ?? update.tool }
    )
    const expected = update.unset ?? {}
    expect(sentBy(update.tool, { ...args, ...mapped })).toEqual(expected)
    expect(sentBy(update.tool, args)).toEqual(expected)
  })

  it.each(UPDATES)('$tool sends what someone chose', (update) => {
    const block = configureUpdate(update, update.chosen)
    expect(sentBy(update.tool, canvasParams(update.tool, block))).toMatchObject(update.sent)
  })
})

/** Tools that read `null` as "clear", which a tool call can send on purpose. */
const NULL_CLEARS = [
  {
    tool: 'asana_update_task',
    block: 'asana',
    operation: 'update_task',
    record: { taskGid: '1', name: 'Renamed' },
    unset: { taskGid: '1', name: 'Renamed', notes: null },
    field: 'assignee',
    argument: 'assignee',
    cleared: { assignee: null },
  },
  {
    tool: 'google_tasks_update',
    block: 'google_tasks',
    operation: 'update',
    record: { taskId: 'task', status: 'completed' },
    unset: { status: 'completed' },
    field: 'due',
    argument: 'due',
    cleared: { due: null },
  },
  {
    tool: 'agentphone_update_conversation',
    block: 'agentphone',
    operation: 'update_conversation',
    record: { conversationId: 'conversation' },
    unset: {},
    field: 'metadata',
    argument: 'metadata',
    cleared: { metadata: null },
  },
  {
    tool: 'ashby_update_candidate',
    block: 'ashby',
    operation: 'update_candidate',
    record: { candidateId: 'candidate' },
    unset: { candidateId: 'candidate' },
    field: 'updateName',
    argument: 'name',
    cleared: { name: null },
  },
  {
    tool: 'circleback_update_action_item',
    block: 'circleback',
    operation: 'update_action_item',
    record: { actionItemId: '1' },
    unset: {},
    field: 'assigneeProfileId',
    argument: 'assigneeProfileId',
    cleared: { assigneeProfileId: null },
  },
  {
    tool: 'discord_update_member',
    block: 'discord',
    operation: 'discord_update_member',
    record: { botToken: 'token', serverId: '1', userId: '2' },
    unset: {},
    field: 'nick',
    argument: 'nick',
    cleared: { nick: null },
  },
]

describe('a field whose null clears the stored value', () => {
  it.each(NULL_CLEARS)('$tool leaves $field alone when nobody set it', (update) => {
    const block = configureUpdate(update)
    expect(sentBy(update.tool, canvasParams(update.tool, block))).toEqual(update.unset)
    expect(
      sentBy(update.tool, canvasParams(update.tool, { ...block, advancedMode: true }))
    ).toEqual(update.unset)
  })

  it.each(NULL_CLEARS)('$tool clears $argument when a model passes null', (update) => {
    const args = {
      ...canvasParams(update.tool, configureUpdate(update)),
      operation: undefined,
      [update.argument]: null,
    }
    const { operation } = update
    const mapped = getBlock(update.block)?.tools.config?.params?.({ ...args }, { operation })
    expect(sentBy(update.tool, { ...args, ...mapped })).toMatchObject(update.cleared)
    expect(sentBy(update.tool, args)).toMatchObject(update.cleared)
  })
})

describe('updates whose request is not a JSON body', () => {
  it('leaves an unset retry count out of the Elasticsearch update URL', () => {
    const { url } = (getTool('elasticsearch_update_document') as ToolConfig).request
    if (typeof url !== 'function') throw new Error('Expected a URL built from the params')
    const params = {
      deploymentType: 'self_hosted',
      host: 'https://search.example.com',
      index: 'orders',
      documentId: '1',
    }
    expect(url({ ...params, retryOnConflict: null })).not.toContain('retry_on_conflict')
    expect(url({ ...params, retryOnConflict: 0 })).toContain('retry_on_conflict=0')
  })

  it.each([
    { sticky: null, sent: null },
    { sticky: 'false', sent: 'false' },
    { sticky: false, sent: 'false' },
  ])('sends a Reddit distinguish sticky of $sticky as $sent', ({ sticky, sent }) => {
    const inputs = {
      operation: 'mod_distinguish',
      modThingId: 't1_comment',
      distinguishHow: 'yes',
      distinguishSticky: sticky,
    }
    const mapped = getBlock('reddit')?.tools.config?.params?.(inputs)
    const body = (getTool('reddit_mod_distinguish') as ToolConfig).request.body?.({
      ...inputs,
      ...mapped,
    })
    expect(new URLSearchParams(String(body)).get('sticky')).toBe(sent)
  })

  it('names only the chosen fields in the GitHub project mutation', () => {
    const block = configureInPanel('github_v2', 'github_update_project', {
      project_id: 'project',
      project_closed: 'false',
    })
    const tool = 'github_update_project_v2'
    const sent = sentBy(tool, canvasParams(tool, { ...block, advancedMode: true }))
    expect(sent.variables).toEqual({ projectId: 'project', closed: false })
    expect(sent.query).not.toContain('title: $title')
  })

  it.each([
    { saved: 'a new block', advancedMode: false, fields: 'bold,italic,underline' },
    {
      saved: 'a saved advanced-mode block',
      advancedMode: true,
      fields: 'bold,italic,underline,strikethrough,smallCaps',
    },
  ])('clears the Slides text switches $saved left off, with nothing else set', (saved) => {
    const block = configureInPanel('google_slides', 'update_text_style', {
      ...SLIDE,
      textObjectId: 'text',
    })
    const tool = 'google_slides_update_text_style'
    const params = canvasParams(tool, { ...block, advancedMode: saved.advancedMode })
    expect(sentBy(tool, params)).toMatchObject({
      requests: [{ updateTextStyle: { style: {}, fields: saved.fields } }],
    })
  })

  it('turns off the Slides video switches left off, with nothing else set', () => {
    const block = configureInPanel('google_slides', 'update_video_properties', {
      ...SLIDE,
      videoPropsObjectId: 'video',
    })
    const tool = 'google_slides_update_video_properties'
    expect(sentBy(tool, canvasParams(tool, block))).toEqual({
      requests: [
        {
          updateVideoProperties: {
            objectId: 'video',
            videoProperties: {},
            fields: 'autoPlay,mute',
          },
        },
      ],
    })
  })
})
