/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

await vi.hoisted(async () => {
  const { useInMemoryBroadcastChannel } = await import('@/stores/broadcast-channel.test-helpers')
  useInMemoryBroadcastChannel()
})

import { InMemoryBroadcastChannel } from '@/stores/broadcast-channel.test-helpers'
import { registerUnsavedWork, saveUnsavedWork } from '@/stores/unsaved-work-registry'

/** Another tab of this browser whose editor needs `saveMs` to save. */
function otherTabSaving(saveMs: number | null): InMemoryBroadcastChannel {
  const tab = new InMemoryBroadcastChannel('sim-unsaved-work')
  tab.onmessage = (event: MessageEvent<{ type: string; requestId: string }>) => {
    if (event.data.type !== 'save') return
    const { requestId } = event.data
    tab.postMessage({ type: 'saving', requestId, tabId: 'other-tab' })
    if (saveMs !== null) {
      setTimeout(() => tab.postMessage({ type: 'saved', requestId, tabId: 'other-tab' }), saveMs)
    }
  }
  return tab
}

describe('saveUnsavedWork', () => {
  const opened: Array<InMemoryBroadcastChannel | (() => void)> = []

  afterEach(() => {
    for (const item of opened.splice(0)) {
      if (typeof item === 'function') item()
      else item.close()
    }
  })

  it("waits for another tab's editor to finish saving", async () => {
    opened.push(otherTabSaving(400))
    const started = Date.now()

    const unsaved = await saveUnsavedWork(3_000)

    expect(unsaved).toEqual({ editors: 0, otherTabs: 0 })
    expect(Date.now() - started).toBeGreaterThanOrEqual(400)
  })

  it('stops waiting at the deadline and reports what is still unsaved', async () => {
    opened.push(otherTabSaving(null))
    opened.push(
      registerUnsavedWork({
        hasUnsavedWork: () => true,
        save: () => new Promise(() => {}),
      })
    )

    const unsaved = await saveUnsavedWork(600)

    expect(unsaved).toEqual({ editors: 1, otherTabs: 1 })
  })

  it("starts this tab's saves and finishes once they land", async () => {
    let saved = false
    opened.push(
      registerUnsavedWork({
        hasUnsavedWork: () => !saved,
        save: async () => {
          saved = true
        },
      })
    )

    expect(await saveUnsavedWork(3_000)).toEqual({ editors: 0, otherTabs: 0 })
  })
})
