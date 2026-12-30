'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

interface DeferredClipboardContent {
  /** Safe text that can be written immediately when promise-backed writes are unavailable. */
  fallback: string
  /** Produces the preferred text when the browser supports promise-backed clipboard items. */
  prepare: () => Promise<string>
}

export type ClipboardContent = string | DeferredClipboardContent

interface UseCopyToClipboardReturn {
  copied: boolean
  copy: (content: ClipboardContent) => Promise<boolean>
}

/**
 * Starts an async clipboard write while the caller still has transient user activation.
 * Deferred text uses `ClipboardItem` when available and an immediate fallback otherwise.
 */
export function writeTextToClipboard(content: ClipboardContent): Promise<void> {
  if (typeof content === 'string') return navigator.clipboard.writeText(content)

  if (typeof ClipboardItem !== 'undefined' && typeof navigator.clipboard.write === 'function') {
    const blob = Promise.resolve()
      .then(() => content.prepare())
      .then((value) => new Blob([value], { type: 'text/plain' }))
    return navigator.clipboard.write([new ClipboardItem({ 'text/plain': blob })])
  }

  return navigator.clipboard.writeText(content.fallback)
}

/** How long every copy control shows `Copied` before it reverts. */
const COPIED_RESET_MS = 1500

/**
 * Copy text to the clipboard with a transient `copied` flag for swap-icon
 * feedback (Copy → Check for 1.5s, the same everywhere).
 *
 * Each `copy()` call resets the timer so back-to-back copies don't stack
 * timeouts, and a failed copy clears `copied` so the flag always reflects the
 * latest attempt; the timer is cleared on unmount.
 *
 * @example
 *   const { copied, copy } = useCopyToClipboard()
 *   <button onClick={() => copy(value)}>
 *     {copied ? <Check /> : <Copy />}
 *   </button>
 */
export function useCopyToClipboard(): UseCopyToClipboardReturn {
  const [copied, setCopied] = useState(false)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const copy = useCallback(async (content: ClipboardContent): Promise<boolean> => {
    if (timerRef.current) clearTimeout(timerRef.current)
    try {
      await writeTextToClipboard(content)
      setCopied(true)
      timerRef.current = setTimeout(() => setCopied(false), COPIED_RESET_MS)
      return true
    } catch {
      setCopied(false)
      return false
    }
  }, [])

  useEffect(
    () => () => {
      if (timerRef.current) clearTimeout(timerRef.current)
    },
    []
  )

  return { copied, copy }
}
