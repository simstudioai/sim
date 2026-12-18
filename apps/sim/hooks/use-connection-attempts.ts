'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

/**
 * The account connections one control has started. One whose window looks closed makes way for the
 * next but is left to finish, since the provider's page may in fact still be open.
 */
export function useConnectionAttempts() {
  const pending = useRef<AbortController | null>(null)
  const leftToFinish = useRef<AbortController[]>([])
  /** The newest attempt, from when its window looks closed until its result arrives. */
  const [closedAttempt, setClosedAttempt] = useState<AbortController | null>(null)

  /** Replaces the pending attempt. Ones left to finish end only by themselves or on unmount. */
  const begin = useCallback(() => {
    pending.current?.abort()
    const controller = new AbortController()
    pending.current = controller
    setClosedAttempt(null)
    const onWindowClosedChange = (isClosed: boolean) => {
      if (isClosed) {
        leftToFinish.current.push(controller)
        pending.current = null
        setClosedAttempt(controller)
      } else {
        leftToFinish.current = leftToFinish.current.filter((attempt) => attempt !== controller)
        setClosedAttempt((current) => (current === controller ? null : current))
      }
    }
    return { controller, onWindowClosedChange }
  }, [])

  useEffect(
    () => () => {
      for (const attempt of [pending.current, ...leftToFinish.current]) attempt?.abort()
    },
    []
  )

  return { pending, isWindowClosed: closedAttempt !== null, begin }
}
