/**
 * @vitest-environment jsdom
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockModuleLoaded, mockResetAllStores } = vi.hoisted(() => ({
  mockModuleLoaded: vi.fn(),
  mockResetAllStores: vi.fn(),
}))

vi.mock('@/stores/reset-all-stores', () => {
  mockModuleLoaded()
  return { resetAllStores: mockResetAllStores }
})

import { desktopToolSession } from '@/app/workspace/[workspaceId]/home/hooks/desktop-tool-lifetimes'
import {
  clearUserData,
  followIdentityBoundariesInOtherTabs,
  RECENT_IMPERSONATIONS_STORAGE_KEY,
} from '@/stores'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

expect(mockModuleLoaded).not.toHaveBeenCalled()

class EnumerableStorage implements Storage {
  get length(): number {
    return Object.keys(this).length
  }

  clear(): void {
    Object.keys(this).forEach((key) => Reflect.deleteProperty(this, key))
  }

  getItem(key: string): string | null {
    const value = Reflect.get(this, key)
    return typeof value === 'string' ? value : null
  }

  key(index: number): string | null {
    return Object.keys(this)[index] ?? null
  }

  removeItem(key: string): void {
    Reflect.deleteProperty(this, key)
  }

  setItem(key: string, value: string): void {
    Object.defineProperty(this, key, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    })
  }
}

describe('clearUserData', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new EnumerableStorage())
    vi.stubGlobal('sessionStorage', new EnumerableStorage())
    useSettingsDirtyStore.getState().reset()
    useSettingsDirtyStore
      .getState()
      .setGuard('old-identity', { isDirty: true, navigationBlocked: true })
  })

  it('clears identity data while preserving device preferences', async () => {
    localStorage.setItem('next-favicon', 'favicon')
    localStorage.setItem('sim-theme', 'dark')
    localStorage.setItem(RECENT_IMPERSONATIONS_STORAGE_KEY, '["user-a"]')
    localStorage.setItem('private-cache', 'remove-me')
    sessionStorage.setItem('mothership-queue', 'private-queued-message')

    const inMemoryResetSucceeded = await clearUserData()

    expect(mockResetAllStores).toHaveBeenCalledOnce()
    expect(inMemoryResetSucceeded).toBe(true)
    expect(localStorage.getItem('next-favicon')).toBe('favicon')
    expect(localStorage.getItem('sim-theme')).toBe('dark')
    expect(localStorage.getItem(RECENT_IMPERSONATIONS_STORAGE_KEY)).toBeNull()
    expect(localStorage.getItem('private-cache')).toBeNull()
    expect(sessionStorage.getItem('mothership-queue')).toBeNull()
    let left = false
    useSettingsDirtyStore.getState().requestLeave(() => {
      left = true
    })
    expect(left).toBe(true)
  })

  it('preserves recent impersonations only across an explicit impersonation transition', async () => {
    localStorage.setItem(RECENT_IMPERSONATIONS_STORAGE_KEY, '["user-a"]')

    await clearUserData({ preserveRecentImpersonations: true })

    expect(localStorage.getItem(RECENT_IMPERSONATIONS_STORAGE_KEY)).toBe('["user-a"]')
  })

  it('clears persisted user data even when the lazy store reset fails', async () => {
    localStorage.setItem('private-cache', 'remove-me')
    mockResetAllStores.mockImplementationOnce(() => {
      throw new Error('Chunk unavailable')
    })

    const inMemoryResetSucceeded = await clearUserData()

    expect(mockResetAllStores).toHaveBeenCalledOnce()
    expect(inMemoryResetSucceeded).toBe(false)
    expect(localStorage.getItem('private-cache')).toBeNull()
    let left = false
    useSettingsDirtyStore.getState().requestLeave(() => {
      left = true
    })
    expect(left).toBe(true)
  })

  it('cancels desktop tools still running for the signed-out identity', async () => {
    const localRead = desktopToolSession().turn('turn-before-sign-out').lease()
    const browserAction = desktopToolSession().turn('other-turn-before-sign-out').lease()
    mockResetAllStores.mockImplementationOnce(() => {
      throw new Error('Chunk unavailable')
    })

    await clearUserData()

    expect(localRead.signal.aborted).toBe(true)
    expect(browserAction.signal.aborted).toBe(true)
    localRead.release()
    browserAction.release()
  })
})

describe('identity boundaries across tabs', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new EnumerableStorage())
    vi.stubGlobal('sessionStorage', new EnumerableStorage())
    mockResetAllStores.mockReset()
  })

  it('tells other tabs without following its own notice', async () => {
    const otherTab = new BroadcastChannel('sim-identity-boundary')
    const received = new Promise<unknown>((resolve) => {
      otherTab.onmessage = (event) => resolve(event.data)
    })
    const unfollow = followIdentityBoundariesInOtherTabs()

    await clearUserData({ preserveRecentImpersonations: true })

    expect(await received).toEqual({ preserveRecentImpersonations: true })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mockResetAllStores).toHaveBeenCalledOnce()
    unfollow()
    otherTab.close()
  })

  it('tells other tabs only once the session has ended', async () => {
    const otherTab = new BroadcastChannel('sim-identity-boundary')
    const notices: unknown[] = []
    otherTab.onmessage = (event) => notices.push(event.data)
    let endSession = () => {}
    const sessionEnded = new Promise<void>((resolve) => {
      endSession = resolve
    })

    const cleared = clearUserData({ notifyOtherTabsAfter: sessionEnded })
    await new Promise((resolve) => setTimeout(resolve, 50))
    expect(mockResetAllStores).toHaveBeenCalledOnce()
    expect(notices).toEqual([])

    endSession()
    await cleared
    await vi.waitFor(() => expect(notices).toHaveLength(1))
    otherTab.close()
  })

  it("clears this tab's data when another tab crosses a boundary", async () => {
    localStorage.setItem('private-cache', 'remove-me')
    const unfollow = followIdentityBoundariesInOtherTabs()
    const otherTab = new BroadcastChannel('sim-identity-boundary')

    otherTab.postMessage({ preserveRecentImpersonations: false })

    await vi.waitFor(() => expect(mockResetAllStores).toHaveBeenCalledOnce())
    expect(localStorage.getItem('private-cache')).toBeNull()
    unfollow()
    otherTab.close()
  })
})
