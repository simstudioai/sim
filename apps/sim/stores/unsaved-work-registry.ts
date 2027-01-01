'use client'

import { noop, sleep } from '@sim/utils/helpers'
import { generateShortId } from '@sim/utils/id'

interface UnsavedWork {
  hasUnsavedWork: () => boolean
  /** Starts saving now; work without it, such as a live document, is already sending. */
  save?: () => Promise<void>
}

type SaveRequest =
  | { type: 'save'; requestId: string; timeoutMs: number }
  | { type: 'saving' | 'saved'; requestId: string; tabId: string }

const unsavedWork = new Set<UnsavedWork>()
const tabId = generateShortId()

const POLL_INTERVAL_MS = 100
const MAX_SAVE_TIMEOUT_MS = 10_000
/** How long other tabs get to say they have edits to save before sign-out stops waiting for them. */
const REPLY_WINDOW_MS = 250

/** Sending and listening share one channel object, which never receives its own messages. */
const channel =
  typeof window === 'undefined' || typeof BroadcastChannel === 'undefined'
    ? null
    : new BroadcastChannel('sim-unsaved-work')

if (channel) {
  channel.addEventListener('message', (event: MessageEvent<SaveRequest>) => {
    const request = event.data
    if (request?.type !== 'save' || countUnsaved() === 0) return
    const { requestId } = request
    channel.postMessage({ type: 'saving', requestId, tabId } satisfies SaveRequest)
    const timeoutMs = Math.min(Number(request.timeoutMs) || 0, MAX_SAVE_TIMEOUT_MS)
    void saveThisTab(timeoutMs).then((unsaved) => {
      // Staying silent leaves the requester counting this tab as unsaved when its wait ends.
      if (unsaved === 0)
        channel.postMessage({ type: 'saved', requestId, tabId } satisfies SaveRequest)
    })
  })
}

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

async function saveThisTab(timeoutMs: number): Promise<number> {
  const deadline = Date.now() + timeoutMs
  for (const work of unsavedWork) {
    if (work.hasUnsavedWork()) work.save?.().catch(noop)
  }
  while (countUnsaved() > 0 && Date.now() < deadline) {
    await sleep(Math.min(POLL_INTERVAL_MS, deadline - Date.now()))
  }
  return countUnsaved()
}

/**
 * Saves the unsaved edits of every registered editor, in this tab and in the browser's other
 * tabs, and waits up to `timeoutMs` for them to reach the server. Returns how many editors in this
 * tab, and how many other tabs, still had unsaved edits when the wait ended.
 */
export async function saveUnsavedWork(
  timeoutMs: number
): Promise<{ editors: number; otherTabs: number }> {
  const requestId = generateShortId()
  const saving = new Set<string>()
  const onReply = (event: MessageEvent<SaveRequest>) => {
    const reply = event.data
    if (reply?.type === 'save' || reply?.requestId !== requestId) return
    if (reply.type === 'saving') saving.add(reply.tabId)
    else saving.delete(reply.tabId)
  }
  channel?.addEventListener('message', onReply)
  try {
    channel?.postMessage({ type: 'save', requestId, timeoutMs } satisfies SaveRequest)
    const deadline = Date.now() + timeoutMs
    const [editors] = await Promise.all([
      saveThisTab(timeoutMs),
      channel ? sleep(REPLY_WINDOW_MS) : undefined,
    ])
    while (saving.size > 0 && Date.now() < deadline) {
      await sleep(Math.min(POLL_INTERVAL_MS, deadline - Date.now()))
    }
    return { editors, otherTabs: saving.size }
  } finally {
    channel?.removeEventListener('message', onReply)
  }
}
