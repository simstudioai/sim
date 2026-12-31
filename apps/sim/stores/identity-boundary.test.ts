/**
 * @vitest-environment jsdom
 */
import { flushMacrotask } from '@sim/testing'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { mockErase } = vi.hoisted(() => ({ mockErase: vi.fn(async () => {}) }))
vi.mock('@/stores/user-data-storage', () => ({ eraseUserDataStorage: mockErase }))

import {
  InMemoryBroadcastChannel,
  useInMemoryBroadcastChannel,
} from '@/stores/broadcast-channel.test-helpers'
import {
  announceIdentityBoundary,
  followIdentityBoundariesInOtherTabs,
} from '@/stores/identity-boundary'

describe('identity boundaries across tabs', () => {
  let otherTab: InMemoryBroadcastChannel
  let unfollow = () => {}

  beforeEach(() => {
    useInMemoryBroadcastChannel()
    mockErase.mockClear()
    sessionStorage.clear()
    sessionStorage.setItem('terminal-active-execution:workflow-1', 'pointer')
    otherTab = new InMemoryBroadcastChannel('sim-identity-boundary')
  })

  afterEach(() => {
    unfollow()
    otherTab.close()
  })

  it('tells other tabs without following its own notice', async () => {
    const received = new Promise((resolve) => {
      otherTab.onmessage = (event) => resolve(event.data)
    })
    unfollow = followIdentityBoundariesInOtherTabs()

    announceIdentityBoundary()

    expect(await received).toEqual({ type: 'identity-boundary' })
    await flushMacrotask()
    expect(mockErase).not.toHaveBeenCalled()
    expect(sessionStorage.getItem('terminal-active-execution:workflow-1')).toBe('pointer')
  })

  it("drops this tab's data when another tab crosses a boundary, past any leave prompt", async () => {
    const leavePrompt = vi.fn((event: BeforeUnloadEvent) => event.preventDefault())
    window.addEventListener('beforeunload', leavePrompt)
    unfollow = followIdentityBoundariesInOtherTabs()

    otherTab.postMessage({ type: 'identity-boundary' })

    await vi.waitFor(() => expect(mockErase).toHaveBeenCalledOnce())
    expect(sessionStorage.length).toBe(0)
    await flushMacrotask()
    window.dispatchEvent(new Event('beforeunload'))
    expect(leavePrompt).not.toHaveBeenCalled()
    window.removeEventListener('beforeunload', leavePrompt)
  })
})
