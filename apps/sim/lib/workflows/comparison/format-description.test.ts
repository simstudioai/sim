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
import type { WorkflowState } from '@sim/workflow-types/workflow'
import type { WorkflowDiffSummary } from '@/lib/workflows/comparison/compare'
import { formatDiffSummaryForDescriptionAsync } from '@/lib/workflows/comparison/describe'
import { resolveValueForDisplay } from '@/lib/workflows/comparison/resolve-values'

const mockGetBlock = getBlock as Mock

function emptyDiffSummary(overrides: Partial<WorkflowDiffSummary> = {}): WorkflowDiffSummary {
  return {
    addedBlocks: [],
    removedBlocks: [],
    modifiedBlocks: [],
    edgeChanges: { added: 0, removed: 0, addedDetails: [], removedDetails: [] },
    loopChanges: { added: 0, removed: 0, modified: 0 },
    parallelChanges: { added: 0, removed: 0, modified: 0 },
    variableChanges: {
      added: 0,
      removed: 0,
      modified: 0,
      addedNames: [],
      removedNames: [],
      modifiedNames: [],
    },
    hasChanges: false,
    ...overrides,
  }
}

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

describe('formatDiffSummaryForDescriptionAsync shared formatting', () => {
  const state: WorkflowState = { blocks: {}, edges: [], loops: {}, parallels: {} }

  it('filters out .properties changes', async () => {
    mockGetBlock.mockReturnValue({ subBlocks: [] })

    const summary = emptyDiffSummary({
      hasChanges: true,
      modifiedBlocks: [
        {
          id: 'block-1',
          type: 'agent',
          name: 'Agent',
          changes: [
            { scope: 'subblock' as const, field: 'systemPrompt', oldValue: 'old', newValue: 'new' },
            {
              scope: 'subblock' as const,
              field: 'systemPrompt.properties',
              oldValue: { some: 'meta' },
              newValue: { some: 'other' },
            },
            {
              scope: 'subblock' as const,
              field: 'model.properties',
              oldValue: {},
              newValue: { x: 1 },
            },
          ],
        },
      ],
    })

    const result = await formatDiffSummaryForDescriptionAsync(summary, state, 'wf-1')
    expect(result).toContain('systemPrompt changed')
    expect(result).not.toContain('.properties')
    expect(result).not.toContain('model.properties')
  })

  it('respects MAX_CHANGES_PER_BLOCK limit of 6', async () => {
    mockGetBlock.mockReturnValue({ subBlocks: [] })

    const changes = Array.from({ length: 8 }, (_, i) => ({
      scope: 'subblock' as const,
      field: `field${i}`,
      oldValue: `old${i}`,
      newValue: `new${i}`,
    }))

    const summary = emptyDiffSummary({
      hasChanges: true,
      modifiedBlocks: [{ id: 'b1', type: 'agent', name: 'Agent', changes }],
    })

    const result = await formatDiffSummaryForDescriptionAsync(summary, state, 'wf-1')
    const lines = result.split('\n')
    const modifiedLines = lines.filter((l) => l.startsWith('Modified'))
    expect(modifiedLines).toHaveLength(6)
    expect(result).toContain('...and 2 more changes in Agent')
  })

  it('truncates edge details beyond MAX_EDGE_DETAILS', async () => {
    const summary = emptyDiffSummary({
      hasChanges: true,
      edgeChanges: {
        added: 5,
        removed: 0,
        addedDetails: [
          { source: 'a', target: 'b', sourceName: 'A', targetName: 'B' },
          { source: 'c', target: 'd', sourceName: 'C', targetName: 'D' },
          { source: 'e', target: 'f', sourceName: 'E', targetName: 'F' },
          { source: 'g', target: 'h', sourceName: 'G', targetName: 'H' },
          { source: 'i', target: 'j', sourceName: 'I', targetName: 'J' },
        ],
        removedDetails: [],
      },
    })

    const result = await formatDiffSummaryForDescriptionAsync(summary, state, 'wf-1')
    const connectionLines = result.split('\n').filter((l) => l.startsWith('Added connection'))
    expect(connectionLines).toHaveLength(3)
    expect(result).toContain('...and 2 more added connection(s)')
  })
})

describe('formatDiffSummaryForDescriptionAsync', () => {
  it('resolves dropdown values to labels', async () => {
    mockGetBlock.mockReturnValue({
      subBlocks: [
        {
          id: 'operation',
          title: 'Operation',
          type: 'dropdown',
          options: [
            { id: 'calendly_get_current_user', label: 'Get Current User' },
            { id: 'calendly_list_event_types', label: 'List Event Types' },
          ],
        },
      ],
    })

    const summary = emptyDiffSummary({
      hasChanges: true,
      modifiedBlocks: [
        {
          id: 'b1',
          type: 'calendly',
          name: 'Calendly',
          changes: [
            {
              scope: 'subblock' as const,
              field: 'operation',
              oldValue: 'calendly_get_current_user',
              newValue: 'calendly_list_event_types',
            },
          ],
        },
      ],
    })

    const mockState = { blocks: {} } as any
    const result = await formatDiffSummaryForDescriptionAsync(summary, mockState, 'wf-1')
    expect(result).toContain(
      'Modified Calendly: Operation changed from "Get Current User" to "List Event Types"'
    )
    expect(result).not.toContain('calendly_get_current_user')
  })
})
