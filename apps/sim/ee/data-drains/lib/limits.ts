export const DATA_DRAIN_LIMITS = {
  pageRows: 100,
  maxRowBytes: 1024 * 1024,
  maxChunkBytes: 4 * 1024 * 1024,
  maxChunksPerRun: 100,
  maxRowsPerRun: 10_000,
  maxBytesPerRun: 100 * 1024 * 1024,
  softDurationMs: 20 * 60_000,
  hardDurationMs: 25 * 60_000,
} as const

/**
 * Consecutive failed runs after which a drain counts as failing. A scheduled run is attempted up
 * to three times, so this is one whole scheduled run lost, not a single dropped connection.
 */
export const FAILING_RUN_THRESHOLD = 3

/** Whether a drain's most recent finished runs, newest first, are a failing streak. */
export function isFailingStreak(finishedRuns: readonly { status: string }[]): boolean {
  const recent = finishedRuns.slice(0, FAILING_RUN_THRESHOLD)
  return recent.length === FAILING_RUN_THRESHOLD && recent.every((run) => run.status === 'failed')
}
