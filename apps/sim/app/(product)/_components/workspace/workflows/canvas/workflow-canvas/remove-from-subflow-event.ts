/** The window event a block's action bar raises to move blocks out of their loop or parallel. */
const REMOVE_FROM_SUBFLOW_EVENT = 'remove-from-subflow'

interface RemoveFromSubflowDetail {
  blockIds: string[]
}

/** Asks the open canvas to move these blocks out of their loop or parallel. */
export function dispatchRemoveFromSubflow(blockIds: string[]) {
  window.dispatchEvent(
    new CustomEvent<RemoveFromSubflowDetail>(REMOVE_FROM_SUBFLOW_EVENT, { detail: { blockIds } })
  )
}

/** Runs `handler` for each request to move blocks out of a subflow; returns the unsubscribe. */
export function onRemoveFromSubflow(handler: (blockIds: string[]) => void): () => void {
  const listener = (event: Event) => {
    if (!(event instanceof CustomEvent)) return
    const detail: unknown = event.detail
    if (typeof detail !== 'object' || detail === null || !('blockIds' in detail)) return
    const { blockIds } = detail
    if (Array.isArray(blockIds) && blockIds.length > 0)
      handler(blockIds.filter((id): id is string => typeof id === 'string'))
  }
  window.addEventListener(REMOVE_FROM_SUBFLOW_EVENT, listener)
  return () => window.removeEventListener(REMOVE_FROM_SUBFLOW_EVENT, listener)
}
