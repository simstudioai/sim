import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({ clearUserData: vi.fn() }))
vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('@/stores', () => ({ clearUserData: mocks.clearUserData }))

import { signOutAndRedirect } from '@/lib/auth/sign-out'

const { mockSignOut } = authClientMockFns

const navigate = vi.fn()
const assign = vi.fn()

beforeEach(() => {
  mockSignOut.mockResolvedValue(undefined)
  mocks.clearUserData.mockResolvedValue(true)
  vi.stubGlobal('window', { location: { assign } })
})

describe('signOutAndRedirect', () => {
  it('tells the desktop app before the session goes', async () => {
    const signingOut = vi.fn(() => expect(mockSignOut).not.toHaveBeenCalled())
    vi.stubGlobal('window', { location: { assign }, simDesktop: { signingOut } })
    await signOutAndRedirect(navigate, '/login?callbackUrl=%2Finvite')
    expect(signingOut).toHaveBeenCalledOnce()
    expect(mockSignOut).toHaveBeenCalledOnce()
  })

  it('signs out of a desktop app too old to be told', async () => {
    vi.stubGlobal('window', { location: { assign }, simDesktop: {} })
    await signOutAndRedirect(navigate)
    expect(navigate).toHaveBeenCalledWith('/login?fromLogout=true')
  })

  it('reloads when in-memory state could not be cleared', async () => {
    mocks.clearUserData.mockResolvedValue(false)
    await signOutAndRedirect(navigate)
    expect(navigate).not.toHaveBeenCalled()
    expect(assign).toHaveBeenCalledWith('/login?fromLogout=true')
  })

  it('treats a sign-out the server refused as failed, and keeps other tabs as they are', async () => {
    mockSignOut.mockResolvedValue({ data: null, error: { message: 'Unavailable', status: 503 } })
    await signOutAndRedirect(navigate)
    const [{ notifyOtherTabsIf }] = mocks.clearUserData.mock.calls[0]
    expect(await notifyOtherTabsIf).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
    expect(assign).toHaveBeenCalledWith('/login?fromLogout=true')
  })

  it('reloads on sign-out failure and still attempts to clear user state', async () => {
    mockSignOut.mockRejectedValue(new Error('offline'))
    await signOutAndRedirect(navigate)
    expect(mocks.clearUserData).toHaveBeenCalledOnce()
    expect(navigate).not.toHaveBeenCalled()
    expect(assign).toHaveBeenCalledWith('/login?fromLogout=true')
  })
})
