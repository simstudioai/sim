/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth/client', () => authClientMock)
const { mockResetAllStores } = vi.hoisted(() => ({ mockResetAllStores: vi.fn() }))
vi.mock('@/stores/reset-all-stores', () => ({ resetAllStores: mockResetAllStores }))

import { SessionExpired } from '@/app/workspace/[workspaceId]/components/session-expired/session-expired'
import { RECENT_IMPERSONATIONS_STORAGE_KEY } from '@/stores'
import { useSettingsDirtyStore } from '@/stores/settings/dirty/store'

const { mockSignOut, mockUseSession } = authClientMockFns

/** `clearUserData` lists the stored keys, which the global `localStorage` mock does not expose. */
class ListableStorage {
  [key: string]: unknown
  getItem(key: string) {
    return this[key] ?? null
  }
  removeItem(key: string) {
    delete this[key]
  }
}

describe('SessionExpired', () => {
  let root: Root
  let container: HTMLDivElement
  const assign = vi.fn()

  async function settleSession(user: string | null, impersonatedBy?: string) {
    mockUseSession.mockReturnValue({
      data: user ? { user: { id: user }, session: { impersonatedBy } } : null,
      isPending: false,
      error: null,
    })
    await act(async () => root.render(<SessionExpired />))
  }

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('location', { assign })
    assign.mockClear()
    mockSignOut.mockClear()
    vi.stubGlobal(
      'localStorage',
      Object.assign(new ListableStorage(), {
        'cached-by-previous-person': 'private',
        [RECENT_IMPERSONATIONS_STORAGE_KEY]: '["person@sim.test"]',
      })
    )
    container = document.createElement('div')
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    vi.useRealTimers()
  })

  it('clears the previous person’s data and reloads once, keeping the new person signed in', async () => {
    await settleSession('person-a')
    await settleSession('person-b')
    await settleSession(null)
    await settleSession('person-b')

    await act(async () => vi.advanceTimersByTimeAsync(0))
    expect(assign).toHaveBeenCalledTimes(1)
    expect(assign).toHaveBeenCalledWith('/home')
    expect(localStorage.getItem('cached-by-previous-person')).toBeNull()
    expect(localStorage.getItem(RECENT_IMPERSONATIONS_STORAGE_KEY)).toBeNull()
    expect(mockSignOut).not.toHaveBeenCalled()
  })

  type SettledSession = [user: string, impersonatedBy?: string]

  it.each<[transition: string, before: SettledSession, after: SettledSession]>([
    ['starts', ['admin'], ['person-b', 'admin']],
    ['stops', ['person-b', 'admin'], ['admin']],
  ])(
    'keeps the admin’s recent impersonations when impersonation %s in another tab',
    async (_transition, before, after) => {
      await settleSession(...before)
      await settleSession(...after)

      await act(async () => vi.advanceTimersByTimeAsync(0))
      expect(assign).toHaveBeenCalledTimes(1)
      expect(localStorage.getItem('cached-by-previous-person')).toBeNull()
      expect(localStorage.getItem(RECENT_IMPERSONATIONS_STORAGE_KEY)).toBe('["person@sim.test"]')
      expect(mockSignOut).not.toHaveBeenCalled()
    }
  )

  it.each([
    ['hangs', () => mockResetAllStores.mockReturnValueOnce(new Promise(() => {}))],
    [
      'throws',
      () =>
        vi.spyOn(useSettingsDirtyStore.getState(), 'reset').mockImplementationOnce(() => {
          throw new Error('Reset failed')
        }),
    ],
  ])(
    'still reloads when clearing %s, and again on request if the reload was cancelled',
    async (_failure, breakClearing) => {
      breakClearing()
      await settleSession('person-a')
      await settleSession('person-b')
      await act(async () => vi.advanceTimersByTimeAsync(3000))
      expect(assign).toHaveBeenCalledTimes(1)

      await act(async () => container.querySelector('button')?.click())
      await act(async () => vi.advanceTimersByTimeAsync(3000))
      expect(assign).toHaveBeenCalledTimes(2)
    }
  )

  it('leaves the tab alone when the same person’s session refreshes', async () => {
    await settleSession('person-a')
    await settleSession('person-a')

    expect(assign).not.toHaveBeenCalled()
    expect(localStorage.getItem('cached-by-previous-person')).toBe('private')
  })
})
