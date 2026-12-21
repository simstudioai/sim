export type RouterTransitionType = 'push' | 'replace' | 'traverse'

type RouterTransitionListener = (navigationType: RouterTransitionType, startTime: number) => void

let listener: RouterTransitionListener | null = null

/**
 * `instrumentation-client.ts` calls this when a client-side navigation starts. It
 * only stamps the start time for a collector that is running, so without consent it does nothing.
 */
export function recordRouterTransitionStart(navigationType: RouterTransitionType): void {
  listener?.(navigationType, performance.now())
}

/** Lets the running browser collector hear navigation starts; the returned function detaches it. */
export function listenToRouterTransitions(onStart: RouterTransitionListener): () => void {
  listener = onStart
  return () => {
    if (listener === onStart) listener = null
  }
}
