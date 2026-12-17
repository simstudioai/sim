import { describe, expect, it } from 'vitest'
import { emptyPiiStages } from '@/lib/guardrails/pii-entities'
import { type RetentionState, retentionChanges } from '@/ee/data-retention/changes'

const state: RetentionState = {
  logDays: 'never',
  softDeleteDays: '30',
  taskCleanupDays: '90',
  unusedDocumentReviewDays: 'never',
  detachedSourceDays: 'never',
  transcriptDays: '7',
  deletedMeetingDays: '30',
  defaultPii: { id: 'default', stages: emptyPiiStages() },
  piiOverrides: [{ id: 'rule', workspaceId: 'workspace-1', stages: emptyPiiStages() }],
  overrides: [{ workspaceId: 'workspace-1', logRetentionHours: 24 }],
}

describe('retentionChanges', () => {
  it.each<[Partial<RetentionState>, unknown]>([
    [{}, {}],
    [{ logDays: '30' }, { logRetentionHours: 720 }],
    [{ softDeleteDays: 'never' }, { softDeleteRetentionHours: null }],
    [{ unusedDocumentReviewDays: '90' }, { unusedDocumentReviewHours: 2160 }],
    [{ detachedSourceDays: '7' }, { detachedConnectorDocumentRetentionHours: 168 }],
    [{ transcriptDays: 'never' }, { meetingTranscriptRetentionHours: null }],
    [{ deletedMeetingDays: 'never' }, { deletedMeetingRetentionHours: null }],
    [{ overrides: [] }, { retentionOverrides: [] }],
  ])('sends only what an admin changed, so another admin keeps the rest: %o', (edit, sent) => {
    expect(retentionChanges(state, { ...structuredClone(state), ...edit })).toEqual(sent)
  })

  it('takes the same workspaces in another order for no change', () => {
    const rules = ['1', '2'].map((id) => ({ id, workspaceId: id, stages: emptyPiiStages() }))
    const overrides = ['1', '2'].map((workspaceId) => ({ workspaceId, logRetentionHours: 24 }))
    const listed = { ...state, piiOverrides: rules, overrides }
    const reordered = { piiOverrides: [...rules].reverse(), overrides: [...overrides].reverse() }
    expect(retentionChanges(listed, { ...listed, ...reordered })).toEqual({})
  })

  it('sends every PII rule when one of them changes', () => {
    const changes = retentionChanges(state, { ...state, piiOverrides: [] })
    expect(Object.keys(changes)).toEqual(['piiRedaction'])
    expect(changes.piiRedaction?.rules).toEqual([
      expect.objectContaining({ id: 'default', workspaceId: null }),
    ])
  })
})
