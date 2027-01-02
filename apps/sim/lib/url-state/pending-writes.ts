interface NuqsThrottleQueue {
  abort: () => string[]
}

interface NuqsDebounceController {
  abortAll: () => void
  queuedQuerySync: { emit: (key: string) => void }
}

/** nuqs stamps its version on `history` once its adapter is mounted; its singletons are keyed by it. */
function nuqsSingleton(scope: string): unknown {
  const stamp: unknown = Reflect.get(history, 'nuqs')
  const version = typeof stamp === 'object' && stamp !== null ? Reflect.get(stamp, 'version') : null
  if (typeof version !== 'string') return undefined
  return (globalThis as Record<symbol, unknown>)[Symbol.for(`nuqs.${version}.${scope}`)]
}

function isThrottleQueue(value: unknown): value is NuqsThrottleQueue {
  return typeof value === 'object' && value !== null && 'abort' in value
}

function isDebounceController(value: unknown): value is NuqsDebounceController {
  return typeof value === 'object' && value !== null && 'abortAll' in value
}

/**
 * Drops nuqs URL writes still waiting out its throttle or debounce window. `instrumentation-client.ts`
 * calls this as a Next navigation starts: a write landing after that is an outside history update
 * to Next, which restores the old route over the navigation. nuqs drops them itself once the new
 * route commits, which is too late, and has no public way to do so sooner, so this runs its own
 * reset on its global queues. A microtask, so a write nuqs is making as the navigation starts
 * finishes first, and it still runs before any pending timer.
 */
export function dropPendingUrlStateWrites(): void {
  queueMicrotask(() => {
    const debounceController = nuqsSingleton('debounce-controller')
    const throttleQueue = nuqsSingleton('throttle-queue')
    if (!isDebounceController(debounceController) || !isThrottleQueue(throttleQueue)) return
    debounceController.abortAll()
    for (const key of throttleQueue.abort()) debounceController.queuedQuerySync.emit(key)
  })
}
