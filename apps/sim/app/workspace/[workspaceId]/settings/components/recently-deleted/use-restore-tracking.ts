import { useMemo, useState } from 'react'

/**
 * Which deleted items are restoring and which are back, for `DeletedItemsList`. A restored item
 * keeps its `entry` so the page can keep showing it (with View) after it leaves the deleted list.
 */
export function useRestoreTracking<Entry>() {
  const [restoringIds, setRestoringIds] = useState<ReadonlySet<string>>(new Set())
  const [restored, setRestored] = useState<ReadonlyMap<string, Entry>>(new Map())
  const restoredIds = useMemo(() => new Set(restored.keys()), [restored])

  /**
   * Marks `id` restoring while `restore` runs and keeps `entry` once it resolves. Awaited per
   * item, because callbacks passed to a mutation's `mutate` fire only for its latest call.
   */
  async function track(
    id: string,
    entry: Entry,
    restore: () => Promise<unknown>,
    onError?: (error: unknown) => void
  ) {
    setRestoringIds((prev) => new Set(prev).add(id))
    try {
      await restore()
      setRestored((prev) => new Map(prev).set(id, entry))
    } catch (error) {
      onError?.(error)
    } finally {
      setRestoringIds((prev) => {
        const next = new Set(prev)
        next.delete(id)
        return next
      })
    }
  }

  return { restoringIds, restored, restoredIds, track }
}
