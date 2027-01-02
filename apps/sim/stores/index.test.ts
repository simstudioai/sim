/**
 * @vitest-environment jsdom
 */
import { flushMacrotask } from '@sim/testing/helpers/async'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { idbKeyvalMock, idbKeyvalMockFns } from '@sim/testing/mocks/idb-keyval.mock'
import {
  identityBoundaryMock,
  identityBoundaryMockFns,
} from '@sim/testing/mocks/identity-boundary.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockModuleLoaded, mockResetAllStores } = vi.hoisted(() => ({
  mockModuleLoaded: vi.fn(),
  mockResetAllStores: vi.fn(),
}))

vi.mock('@/stores/identity-boundary', () => identityBoundaryMock)
vi.mock('idb-keyval', () => idbKeyvalMock)

vi.mock('@/stores/reset-all-stores', () => {
  mockModuleLoaded()
  return { resetAllStores: mockResetAllStores }
})

import { desktopToolSession } from '@/app/workspace/[workspaceId]/home/hooks/desktop-tool-lifetimes'
import { clearUserData, RECENT_IMPERSONATIONS_STORAGE_KEY } from '@/stores'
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

describe('telling other tabs', () => {
  beforeEach(() => {
    vi.stubGlobal('localStorage', new EnumerableStorage())
    vi.stubGlobal('sessionStorage', new EnumerableStorage())
    mockResetAllStores.mockReset()
    identityBoundaryMockFns.mockAnnounceIdentityBoundary.mockClear()
    idbKeyvalMockFns.mockClear.mockClear()
    idbKeyvalMockFns.store.clear()
  })

  it('erases IndexedDB and tells other tabs once, only after the session has ended', async () => {
    const sessionEnded = createDeferred<boolean>()

    const cleared = clearUserData({ sessionEndedIf: sessionEnded.promise })
    await vi.waitFor(() => expect(mockResetAllStores).toHaveBeenCalledOnce())
    await flushMacrotask()
    expect(identityBoundaryMockFns.mockAnnounceIdentityBoundary).not.toHaveBeenCalled()
    expect(idbKeyvalMockFns.mockClear).not.toHaveBeenCalled()

    sessionEnded.resolve(true)
    await cleared
    expect(idbKeyvalMockFns.mockClear).toHaveBeenCalledOnce()
    expect(identityBoundaryMockFns.mockAnnounceIdentityBoundary).toHaveBeenCalledOnce()
  })

  it('keeps other tabs and the unsynced edits in IndexedDB when the session did not end', async () => {
    idbKeyvalMockFns.store.set('autosave-draft:file-1', { content: 'offline edit' })

    await clearUserData({ sessionEndedIf: Promise.resolve(false) })

    expect(mockResetAllStores).toHaveBeenCalledOnce()
    expect(identityBoundaryMockFns.mockAnnounceIdentityBoundary).not.toHaveBeenCalled()
    expect(idbKeyvalMockFns.store.get('autosave-draft:file-1')).toEqual({ content: 'offline edit' })
  })
})
