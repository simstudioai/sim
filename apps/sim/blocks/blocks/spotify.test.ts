/**
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest'
import { SpotifyBlock } from '@/blocks/blocks/spotify'
import type { BlockToolParamsContext } from '@/blocks/types'

/** Merges the mapper's result over the inputs the way the generic handler and tool calls do. */
function toolParams(inputs: Record<string, unknown>, context?: BlockToolParamsContext) {
  return { ...inputs, ...SpotifyBlock.tools.config?.params?.(inputs, context) }
}

describe('Spotify player params', () => {
  it('transfers playback to the Target Device ID', () => {
    expect(
      toolParams({ operation: 'spotify_transfer_playback', target_device_id: 'kitchen' })
    ).toMatchObject({ device_id: 'kitchen' })
  })

  it.each([true, false])('sets shuffle to the switch value %s', (shuffle) => {
    expect(
      toolParams({ operation: 'spotify_set_shuffle', shuffle_state: shuffle, device_id: 'kitchen' })
    ).toMatchObject({ state: shuffle, device_id: 'kitchen' })
  })

  it("keeps the model's own args on a tool call that leaves the block fields blank", () => {
    expect(
      toolParams(
        { target_device_id: '', device_id: 'kitchen' },
        { operation: 'spotify_transfer_playback' }
      )
    ).toMatchObject({ device_id: 'kitchen' })
    expect(toolParams({ state: false }, { operation: 'spotify_set_shuffle' })).toMatchObject({
      state: false,
    })
  })
})
