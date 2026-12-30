import { useCallback, useRef, useState } from 'react'
import type { DesktopPreferences, SimDesktopApi } from '@sim/desktop-bridge'
import { toast } from '@sim/emcn'
import { getDesktopBridge, setDesktopPreferencesSnapshot } from '@/lib/desktop'

/**
 * The shared shape of every desktop-preference mutation: call a bridge
 * method, publish the returned preferences (to the caller's state and to the
 * module snapshot the synchronous desktop gates read), toast on failure, and
 * expose a per-action pending flag. Instantiate once per action so each
 * control disables independently.
 *
 * `run` returns the next preferences to publish, or nothing to skip
 * publishing without an error (e.g. the user cancelled a chooser dialog).
 * Throwing raises an error toast: `error` is its `Couldn't …` title, or the title and a
 * description that says what the failure means.
 *
 * `mutate` is referentially stable across renders (the arguments are read
 * through refs), so it can be handed to memoized children directly.
 */
export function useDesktopPreferenceMutation<Args extends unknown[]>(
  run: (bridge: SimDesktopApi, ...args: Args) => Promise<DesktopPreferences | null | undefined>,
  error: string | { title: string; description: string },
  onPreferences: (next: DesktopPreferences) => void
): { pending: boolean; mutate: (...args: Args) => Promise<void> } {
  const [pending, setPending] = useState(false)
  const configRef = useRef<{
    run: typeof run
    error: typeof error
    onPreferences: typeof onPreferences
  } | null>(null)
  configRef.current = { run, error, onPreferences }

  const mutate = useCallback(async (...args: Args) => {
    const bridge = getDesktopBridge()
    const latestRun = configRef.current?.run
    if (!bridge || !latestRun) return
    setPending(true)
    try {
      const next = await latestRun(bridge, ...args)
      if (!next) return
      configRef.current?.onPreferences(next)
      setDesktopPreferencesSnapshot(next)
    } catch {
      const copy = configRef.current?.error
      if (!copy) return
      if (typeof copy === 'string') toast.error(copy)
      else toast.error(copy.title, { description: copy.description })
    } finally {
      setPending(false)
    }
  }, [])

  return { pending, mutate }
}
