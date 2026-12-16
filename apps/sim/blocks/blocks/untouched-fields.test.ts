/**
 * An optional field nobody set must not reach the provider on an update. Each case drives a block
 * the way a person does: dropped on the canvas, given an operation in the panel, the fields they
 * care about set, and every empty dropdown the panel shows filled as the panel fills it. The block
 * then runs through the serializer and its mapper to the request its tool sends. A dropdown filled
 * with its first option, or a switch holding a create default, would reach the provider on every
 * update.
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
import { isNonEmpty } from '@/tools/merge-params'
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

/** The body the block's tool sends when the block runs. */
function requestBody(block: BlockState, tool: ToolConfig): Record<string, unknown> {
  const serialized = new Serializer().serializeWorkflow({ [block.id]: block }, [], {}, {}, false)
  const params = serialized.blocks[0].config.params
  const mapped = getBlock(block.type)?.tools.config?.params?.({ ...params }) ?? {}
  const body = tool.request.body
  if (typeof body !== 'function') throw new Error(`${tool.id} sends no body`)
  const sent = body({ ...params, ...mapped })
  if (typeof sent !== 'object' || sent === null || sent instanceof FormData) {
    throw new Error(`${tool.id} sends no JSON body`)
  }
  return structuredClone(sent)
}

describe('an update leaves fields nobody set alone', () => {
  it.each([
    {
      field: 'Spotify playlist visibility',
      type: 'spotify',
      operation: 'spotify_update_playlist',
      chosen: { playlistId: 'playlist', newName: 'Renamed' },
      tool: spotifyUpdatePlaylistTool,
      sent: ['name', 'Renamed'],
      leftAlone: 'public',
    },
    {
      field: 'Spotify playlist visibility left empty',
      type: 'spotify',
      operation: 'spotify_update_playlist',
      chosen: { playlistId: 'playlist', newName: 'Renamed', public: '' },
      tool: spotifyUpdatePlaylistTool,
      sent: ['name', 'Renamed'],
      leftAlone: 'public',
    },
    {
      field: 'Datadog archive reason',
      type: 'datadog',
      operation: 'datadog_update_security_signal_state',
      chosen: { signalId: 'signal', signalState: 'archived' },
      tool: updateSecuritySignalStateTool,
      sent: ['data.attributes.state', 'archived'],
      leftAlone: 'data.attributes.archive_reason',
    },
  ])('does not send the $field', ({ type, operation, chosen, tool, sent, leftAlone }) => {
    const body = requestBody(configureInPanel(type, operation, chosen), tool as ToolConfig)
    expect(body).toHaveProperty(sent[0], sent[1])
    expect(body).not.toHaveProperty(leftAlone)
  })

  it('sends the Spotify visibility someone chose on an update', () => {
    const block = configureInPanel('spotify', 'spotify_update_playlist', {
      playlistId: 'playlist',
      public: false,
    })
    expect(requestBody(block, spotifyUpdatePlaylistTool as ToolConfig)).toHaveProperty(
      'public',
      false
    )
  })
})
