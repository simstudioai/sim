'use client'

import { sleep } from '@sim/utils/helpers'

interface UnsavedWork {
  hasUnsavedWork: () => boolean
  /** Starts saving now; work without it, such as a live document, is already sending. */
  save?: () => Promise<void>
}

const unsavedWork = new Set<UnsavedWork>()

const POLL_INTERVAL_MS = 100

/** Registers an editor whose unsaved edits sign-out saves first. Returns its unregister. */
export function registerUnsavedWork(work: UnsavedWork): () => void {
  unsavedWork.add(work)
  return () => {
    unsavedWork.delete(work)
  }
}

function countUnsaved(): number {
  let count = 0
  for (const work of unsavedWork) if (work.hasUnsavedWork()) count++
  return count
}

/**
 * Saves every registered editor's unsaved edits and waits up to `timeoutMs` for them to reach
 * the server. Returns how many still have unsaved edits.
 */
export async function saveUnsavedWork(timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs
  for (const work of unsavedWork) {
    if (work.hasUnsavedWork()) work.save?.().catch(() => {})
  }
  while (countUnsaved() > 0 && Date.now() < deadline) {
    await sleep(Math.min(POLL_INTERVAL_MS, deadline - Date.now()))
  }
  return countUnsaved()
}
