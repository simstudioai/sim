import { describe, expect, it } from 'vitest'
import { describeSavedRunChanges } from '@/lib/logs/execution/saved-run-changes'
import type { SerializableExecutionState } from '@/executor/execution/types'

function state(outputs: Record<string, unknown>): SerializableExecutionState {
  return {
    blockStates: Object.fromEntries(
      Object.entries(outputs).map(([id, output]) => [
        id,
        { output: output as Record<string, unknown>, executed: true, executionTime: 1 },
      ])
    ),
    executedBlocks: Object.keys(outputs),
    blockLogs: [],
    decisions: { router: {}, condition: {} },
    completedLoops: [],
    activeExecutionPath: [],
  }
}

describe('describeSavedRunChanges', () => {
  it('names a block whose saved output masking replaced, so a retry cannot reuse it', () => {
    const changes = describeSavedRunChanges({
      usedInput: {},
      savedInput: {},
      usedState: state({ lookup: { email: 'jane@acme.com' }, start: { ok: true } }),
      savedState: state({ lookup: { email: '<EMAIL_ADDRESS>' }, start: { ok: true } }),
      blockOutputsMasked: true,
    })
    expect(changes.changedBlockIds).toEqual(['lookup'])
  })

  it('treats a value the log stores as JSON as unchanged, so a date alone does not block a retry', () => {
    const when = new Date('2026-12-11T00:00:00.000Z')
    const changes = describeSavedRunChanges({
      usedInput: { when },
      savedInput: { when: when.toISOString() },
      usedState: state({ start: { when, skipped: undefined } }),
      savedState: state({ start: { when: when.toISOString() } }),
      blockOutputsMasked: true,
    })
    expect(changes).toEqual({ inputChanged: false, changedBlockIds: [] })
  })
})
