import type { SerializableExecutionState } from '@/executor/execution/types'

/**
 * Where a run's saved log differs from what the run itself used.
 *
 * The log keeps a display copy: the input is cut and has API keys redacted, and
 * a workspace that masks personal data in logs masks both the input and every
 * block's output. A retry rebuilt from that copy would feed the cut or masked
 * values to the steps it runs, so it may reuse only what is unchanged.
 */
export interface SavedRunChanges {
  /** The saved input is not exactly the input the run received. */
  inputChanged: boolean
  /** Blocks whose saved output is not the output the run produced. */
  changedBlockIds: string[]
}

/** Compares as the log stores values: JSON, where a `Date` is its ISO string and `undefined` is absent. */
function sameAsStored(used: unknown, saved: unknown): boolean {
  if (used === saved) return true
  try {
    return JSON.stringify(used) === JSON.stringify(saved)
  } catch {
    return false
  }
}

/**
 * Records which saved values differ from the ones the run used.
 *
 * `blockOutputsMasked` says whether log masking ran over the execution state:
 * nothing else rewrites block outputs on the way to the log, so when it did not
 * run, no block output is compared.
 */
export function describeSavedRunChanges(params: {
  usedInput: unknown
  savedInput: unknown
  usedState: SerializableExecutionState | undefined
  savedState: SerializableExecutionState | undefined
  blockOutputsMasked: boolean
}): SavedRunChanges {
  const { usedInput, savedInput, usedState, savedState, blockOutputsMasked } = params
  const changedBlockIds: string[] = []
  if (blockOutputsMasked && usedState) {
    for (const [blockId, used] of Object.entries(usedState.blockStates)) {
      const saved = savedState?.blockStates[blockId]
      if (!saved || !sameAsStored(used.output, saved.output)) changedBlockIds.push(blockId)
    }
  }
  return { inputChanged: !sameAsStored(usedInput, savedInput), changedBlockIds }
}
