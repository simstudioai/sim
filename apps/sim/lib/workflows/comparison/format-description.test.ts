import type { Mock } from 'vitest'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { getBlock } from '@/blocks/registry'

const { mockLoadAllSelectorOptions } = vi.hoisted(() => ({
  mockLoadAllSelectorOptions: vi.fn(),
}))

vi.mock('@/triggers/constants', () => ({
  TRIGGER_RUNTIME_SUBBLOCK_IDS: [],
}))

vi.mock('@/blocks/types', () => ({
  SELECTOR_TYPES_HYDRATION_REQUIRED: ['channel-selector'],
}))

vi.mock('@/executor/constants', () => ({
  isUuid: (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v),
}))

vi.mock('@/hooks/queries/oauth/credentials', () => ({
  fetchOAuthCredentialDetail: vi.fn(() => []),
}))

vi.mock('@/lib/selectors/client/execute-selector', () => ({
  executeSelectorRequest: vi.fn(() => ({ kind: 'detail', item: null })),
  loadAllSelectorOptions: mockLoadAllSelectorOptions,
}))

import { WorkflowBuilder } from '@sim/testing'
import { resolveValueForDisplay } from '@/lib/workflows/comparison/resolve-values'

const mockGetBlock = getBlock as Mock

beforeEach(() => {
  mockLoadAllSelectorOptions.mockResolvedValue({ items: [], truncated: false })
})

describe('resolveValueForDisplay', () => {
  it('preserves a raw selector ID when the loaded catalog is incomplete', async () => {
    mockGetBlock.mockReturnValue({
      subBlocks: [
        {
          id: 'channel',
          title: 'Channel',
          type: 'channel-selector',
          selectorKey: 'slack.channels',
        },
      ],
    })
    mockLoadAllSelectorOptions.mockResolvedValue({ items: [], truncated: true })

    const channelId = 'C12345678'
    const result = await resolveValueForDisplay(channelId, {
      blockType: 'slack',
      subBlockId: 'channel',
      workflowId: 'wf-1',
      currentState: new WorkflowBuilder().build(),
    })

    expect(result).toEqual({
      original: channelId,
      displayLabel: channelId,
      resolved: false,
    })
  })
})
