import { describe, expect, it } from 'vitest'
import {
  getDependentResets,
  getSubBlocksDependingOnChange,
  getTransitiveSubBlockDependents,
} from '@/lib/workflows/subblocks/dependencies'
import { SpotifyBlock } from '@/blocks/blocks/spotify'
import type { SubBlockConfig } from '@/blocks/types'

describe('getSubBlocksDependingOnChange', () => {
  it('matches dependents through canonical basic and advanced siblings', () => {
    const subBlocks: SubBlockConfig[] = [
      {
        id: 'channel',
        title: 'Channel',
        type: 'channel-selector',
        canonicalParamId: 'channelId',
        mode: 'basic',
      },
      {
        id: 'manualChannel',
        title: 'Channel ID',
        type: 'short-input',
        canonicalParamId: 'channelId',
        mode: 'advanced',
      },
      {
        id: 'messageId',
        title: 'Message ID',
        type: 'short-input',
        dependsOn: ['channelId'],
      },
      {
        id: 'threadTs',
        title: 'Thread Timestamp',
        type: 'short-input',
        dependsOn: ['otherField'],
      },
    ]

    expect(
      getSubBlocksDependingOnChange(subBlocks, 'manualChannel').map((subBlock) => subBlock.id)
    ).toEqual(['messageId'])
    expect(
      getSubBlocksDependingOnChange(subBlocks, 'channel').map((subBlock) => subBlock.id)
    ).toEqual(['messageId'])
  })

  it('matches object-form dependencies when any listed dependency changes', () => {
    const subBlocks: SubBlockConfig[] = [
      { id: 'credential', title: 'Credential', type: 'oauth-input' },
      { id: 'teamId', title: 'Team', type: 'short-input' },
      {
        id: 'projectId',
        title: 'Project',
        type: 'short-input',
        dependsOn: { all: ['credential'], any: ['teamId'] },
      },
    ]

    expect(
      getSubBlocksDependingOnChange(subBlocks, 'credential').map((subBlock) => subBlock.id)
    ).toEqual(['projectId'])
    expect(
      getSubBlocksDependingOnChange(subBlocks, 'teamId').map((subBlock) => subBlock.id)
    ).toEqual(['projectId'])
  })
})

describe('getTransitiveSubBlockDependents', () => {
  it('returns transitive dependents without cycling', () => {
    const subBlocks: SubBlockConfig[] = [
      { id: 'credential', title: 'Credential', type: 'oauth-input' },
      { id: 'project', title: 'Project', type: 'project-selector', dependsOn: ['credential'] },
      { id: 'issue', title: 'Issue', type: 'file-selector', dependsOn: ['project'] },
      { id: 'assignee', title: 'Assignee', type: 'user-selector', dependsOn: ['issue'] },
      { id: 'unrelated', title: 'Unrelated', type: 'short-input' },
    ]

    expect(getTransitiveSubBlockDependents(subBlocks, ['credential'])).toEqual([
      { subBlockId: 'project', reason: 'project depends on credential' },
      { subBlockId: 'issue', reason: 'issue depends on project' },
      { subBlockId: 'assignee', reason: 'assignee depends on issue' },
    ])
  })
})

describe('getDependentResets', () => {
  it('unsets a create default when the operation changes to an update', () => {
    const resets = getDependentResets(SpotifyBlock.subBlocks, 'operation', {
      operation: 'spotify_update_playlist',
      public: true,
    })
    expect(resets).toContainEqual({ subBlockId: 'public', value: null })
  })

  it('brings back a create default when the operation changes to a create', () => {
    const resets = getDependentResets(SpotifyBlock.subBlocks, 'operation', {
      operation: 'spotify_create_playlist',
      public: null,
    })
    expect(resets).toContainEqual({ subBlockId: 'public', value: true })
  })

  it('clears a selection, rather than refilling a default, when another field changes', () => {
    const subBlocks: SubBlockConfig[] = [
      { id: 'credential', title: 'Credential', type: 'oauth-input' },
      {
        id: 'folder',
        title: 'Folder',
        type: 'dropdown',
        options: [{ label: 'Inbox', id: 'INBOX' }],
        value: () => 'INBOX',
        dependsOn: ['credential'],
      },
    ]
    expect(
      getDependentResets(subBlocks, 'credential', { credential: 'other', folder: 'Archive' })
    ).toEqual([{ subBlockId: 'folder', value: '' }])
  })
})
