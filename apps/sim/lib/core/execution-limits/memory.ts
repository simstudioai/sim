import { getHeapStatistics } from 'node:v8'
import { createLogger } from '@sim/logger'
import { combineExecutionAbortSignals } from '@/lib/core/execution-limits/types'

const logger = createLogger('ExecutionMemoryGuard')

const GIB = 1024 * 1024 * 1024

/**
 * Share of the machine's memory, and of V8's heap limit, a run may use before it is stopped,
 * leaving room to finalize its log. Healthy runs have completed at over 80% of their preset, so a
 * lower bar fails good runs. Under Node the heap is checked too, because V8 caps it below the
 * machine size, so a heap-bound run hits V8's out-of-memory crash before RSS reaches the bar.
 */
const EXECUTION_MEMORY_LIMIT_FRACTION = 0.9

const MEMORY_SAMPLE_INTERVAL_MS = 5_000

const MEMORY_LIMIT_ABORT_MESSAGE = 'memory_limit'

/** The run's user-facing error when the memory guard stops it. */
export const EXECUTION_MEMORY_LIMIT_ERROR = 'This run used too much memory and was stopped'

interface MemorySample {
  rssBytes: number
  heapUsedBytes: number
  /** `null` where the runtime enforces no heap limit, so RSS alone bounds the run. */
  heapLimitBytes: number | null
}

interface ActiveMemoryGuard {
  limitBytes: number
  readMemory: () => MemorySample
}

let activeGuard: ActiveMemoryGuard | undefined

/**
 * V8's heap limit, which is fixed for the life of the process. Bun runs JavaScriptCore, which
 * enforces none: its heap grows with the memory the container allows, which RSS already bounds,
 * and its `getHeapStatistics()` walks the whole heap to report an estimated limit.
 */
const HEAP_LIMIT_BYTES = process.versions.bun ? null : getHeapStatistics().heap_size_limit

/** Cheap on both runtimes, unlike `getHeapStatistics()` under Bun, so it can run every sample. */
function readProcessMemory(): MemorySample {
  const { rss, heapUsed } = process.memoryUsage()
  return { rssBytes: rss, heapUsedBytes: heapUsed, heapLimitBytes: HEAP_LIMIT_BYTES }
}

function isOverLimit(sample: MemorySample, limitBytes: number): boolean {
  return (
    sample.rssBytes > limitBytes ||
    (sample.heapLimitBytes !== null &&
      sample.heapUsedBytes > sample.heapLimitBytes * EXECUTION_MEMORY_LIMIT_FRACTION)
  )
}

/** Whether an execution signal was aborted by {@link runWithExecutionMemoryGuard}. */
export function isMemoryLimitAbortReason(reason: unknown): boolean {
  return (
    reason instanceof DOMException &&
    reason.name === 'AbortError' &&
    reason.message === MEMORY_LIMIT_ABORT_MESSAGE
  )
}

/**
 * Whether this process is already past the active run's memory limit. Always `false` outside
 * {@link runWithExecutionMemoryGuard}, so a shared web process never sheds work on its own RSS.
 */
export function isExecutionMemoryHigh(): boolean {
  if (!activeGuard) return false
  return isOverLimit(activeGuard.readMemory(), activeGuard.limitBytes)
}

/**
 * Aborts the run's signal once process RSS, or under Node the V8 heap, passes its limit, so the run
 * fails with a terminal log instead of being OOM-killed with none. The guard is process-wide: one
 * run per task process.
 */
export async function runWithExecutionMemoryGuard<T>(
  machineMemoryBytes: number,
  parentSignal: AbortSignal | undefined,
  run: (signal: AbortSignal) => Promise<T>,
  readMemory: () => MemorySample = readProcessMemory
): Promise<T> {
  const limitBytes = Math.floor(machineMemoryBytes * EXECUTION_MEMORY_LIMIT_FRACTION)
  const memoryController = new AbortController()
  const signal = parentSignal
    ? combineExecutionAbortSignals([parentSignal, memoryController.signal])
    : memoryController.signal

  const guard: ActiveMemoryGuard = { limitBytes, readMemory }
  activeGuard = guard
  const interval = setInterval(() => {
    if (signal.aborted) return
    const sample = readMemory()
    if (!isOverLimit(sample, limitBytes)) return
    logger.error('Stopping workflow run: process memory exceeded its limit', {
      ...sample,
      limitBytes,
    })
    memoryController.abort(new DOMException(MEMORY_LIMIT_ABORT_MESSAGE, 'AbortError'))
  }, MEMORY_SAMPLE_INTERVAL_MS)
  interval.unref()

  try {
    return await run(signal)
  } finally {
    clearInterval(interval)
    if (activeGuard === guard) activeGuard = undefined
  }
}

/**
 * Wraps a workflow-running Trigger.dev task's job in the memory guard, sized from the machine
 * the run actually got.
 */
export function guardExecutionMemory<P, R>(
  execute: (payload: P, signal: AbortSignal) => Promise<R>
) {
  return (payload: P, params: { signal: AbortSignal; ctx: { machine: { memory: number } } }) =>
    runWithExecutionMemoryGuard(params.ctx.machine.memory * GIB, params.signal, (signal) =>
      execute(payload, signal)
    )
}
