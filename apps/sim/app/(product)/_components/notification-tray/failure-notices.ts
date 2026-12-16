import type { FailureReport, FailureSink } from '@sim/emcn/status'
import type { QueryClient } from '@tanstack/react-query'
import type { PlatformNotices } from '@/app/(product)/_components/notification-tray/notification-tray'

/**
 * Runs a retry, then resolves once the queries and mutations it started have settled and React has
 * committed their result, so a view that recovered has already withdrawn its failure.
 */
function settle(client: QueryClient | undefined, retry: () => void): Promise<void> {
  const queries = client?.getQueryCache()
  const mutations = client?.getMutationCache()
  const fetching = new Set(queries?.findAll({ fetchStatus: 'fetching' }))
  const pending = new Set(mutations?.findAll({ status: 'pending' }))
  retry()
  const started = (queries?.findAll({ fetchStatus: 'fetching' }) ?? []).filter(
    (query) => !fetching.has(query)
  )
  const submitted = (mutations?.findAll({ status: 'pending' }) ?? []).filter(
    (mutation) => !pending.has(mutation)
  )
  const busy = () =>
    started.some((query) => query.state.fetchStatus !== 'idle') ||
    submitted.some((mutation) => mutation.state.status === 'pending')
  return new Promise((resolve) => {
    // Two tasks: React Query tells its observers a task after its cache, and React commits before the second.
    const finish = () => window.setTimeout(() => window.setTimeout(resolve))
    if (!busy()) return finish()
    const unsubscribe = [queries?.subscribe(check), mutations?.subscribe(check)]
    function check() {
      if (busy()) return
      for (const stop of unsubscribe) stop?.()
      finish()
    }
  })
}

/**
 * Failed reads as tray notices: one per failure however many views raise it, withdrawn once the last
 * of them recovers or unmounts. Retry runs the newest view's retry and, once that attempt settles,
 * raises the notice again while a view still shows the failure.
 */
export function createFailureSink(
  tray: PlatformNotices,
  client: QueryClient | undefined
): FailureSink {
  const views = new Map<string, FailureReport[]>()
  const shown = new Set<string>()
  const noticeId = (key: string) => `failure:${key}`
  function show(failure: FailureReport) {
    shown.add(failure.key)
    tray.notify({
      id: noticeId(failure.key),
      title: failure.title,
      description: failure.description,
      variant: 'error',
      action: failure.retry ? 'Retry' : undefined,
      onAction: failure.retry ? () => void retry(failure.key) : undefined,
      onUserDismiss: () => shown.delete(failure.key),
    })
  }
  async function retry(key: string) {
    const failure = views.get(key)?.at(-1)
    if (!failure?.retry) return
    await settle(client, failure.retry)
    const current = views.get(key)?.at(-1)
    if (current && !shown.has(key)) show(current)
  }
  return {
    raise(failure) {
      const raised = views.get(failure.key) ?? []
      views.set(failure.key, [...raised, failure])
      if (!raised.length) show(failure)
      return () => {
        const rest = (views.get(failure.key) ?? []).filter((view) => view !== failure)
        if (rest.length) {
          views.set(failure.key, rest)
          return
        }
        views.delete(failure.key)
        shown.delete(failure.key)
        tray.dismiss(noticeId(failure.key))
      }
    },
  }
}
