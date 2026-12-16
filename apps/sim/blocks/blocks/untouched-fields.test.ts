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
