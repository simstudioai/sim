import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  clearDependentToolParams,
  getParamsForToolOperation,
} from '@/app/workspace/[workspaceId]/w/[workflowId]/components/panel/components/editor/components/sub-block/components/tool-input/param-dependents'
import { SpotifyBlock } from '@/blocks/blocks/spotify'
import { getBlock } from '@/blocks/registry'
import type { BlockConfig, SubBlockConfig } from '@/blocks/types'
import type { ToolMetadata } from '@/tools/metadata'
import { spotifyCreatePlaylistTool } from '@/tools/spotify/create_playlist'
import { spotifyUpdatePlaylistTool } from '@/tools/spotify/update_playlist'

const blockWith = (subBlocks: SubBlockConfig[]): BlockConfig =>
  ({ name: 'Tool', description: '', subBlocks, outputs: {} }) as unknown as BlockConfig

describe('clearDependentToolParams', () => {
  it('clears transitively (a grandchild dependent is also cleared)', () => {
    vi.mocked(getBlock).mockReturnValue(
      blockWith([
        { id: 'credential', title: 'Credential', type: 'oauth-input' },
        { id: 'folder', title: 'Label', type: 'folder-selector', dependsOn: ['credential'] },
        { id: 'thread', title: 'Thread', type: 'short-input', dependsOn: ['folder'] },
      ])
    )
    const result = clearDependentToolParams(
      'gmail',
      { credential: 'cred-2', folder: 'INBOX', thread: 't-1' },
      'credential'
    )
    expect(result.folder).toBe('')
    expect(result.thread).toBe('')
  })

  it('clears a dependent when a canonical-pair member changes (advanced member, dependent on the canonical id)', () => {
    vi.mocked(getBlock).mockReturnValue(
      blockWith([
        {
          id: 'credential',
          title: 'Credential',
          type: 'oauth-input',
          canonicalParamId: 'credential',
          mode: 'basic',
        },
        {
          id: 'manualCredential',
          title: 'Credential ID',
          type: 'short-input',
          canonicalParamId: 'credential',
          mode: 'advanced',
        },
        { id: 'folder', title: 'Label', type: 'folder-selector', dependsOn: ['credential'] },
      ])
    )
    const result = clearDependentToolParams(
      'gmail',
      { manualCredential: 'mc-2', folder: 'INBOX' },
      'manualCredential'
    )
    // The shared walk expands the canonical group, so an advanced-member change clears the dependent.
    expect(result.folder).toBe('')
  })
})

describe('getParamsForToolOperation', () => {
  beforeEach(() => {
    vi.mocked(getBlock).mockReturnValue(SpotifyBlock)
  })

  it('leaves Update Playlist visibility unset after a row switches from Create Playlist', () => {
    const params = getParamsForToolOperation(
      { type: 'spotify', params: { name: 'Mix', public: 'true' } },
      spotifyUpdatePlaylistTool as unknown as ToolMetadata,
      'spotify_update_playlist'
    )
    expect(params.public ?? '').toBe('')
  })

  it('brings back Create Playlist visibility after a row switches from Update Playlist', () => {
    const params = getParamsForToolOperation(
      { type: 'spotify', params: { playlistId: 'playlist' } },
      spotifyCreatePlaylistTool as unknown as ToolMetadata,
      'spotify_create_playlist'
    )
    expect(params.public).toBe('true')
  })
})
