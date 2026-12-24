import { authMockFns } from '@sim/testing'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { describe, expect, it, vi } from 'vitest'

const { mockResolveAppEntryPath, mockCanVerifyEmailWithCode } = vi.hoisted(() => ({
  mockResolveAppEntryPath: vi.fn(),
  mockCanVerifyEmailWithCode: vi.fn(),
}))

vi.mock('next/navigation', () => nextNavigationMock)

vi.mock('@/lib/navigation/resolve-app-entry', () => ({
  resolveAppEntryPath: mockResolveAppEntryPath,
}))

vi.mock('@/lib/auth/email-verification-route', () => ({
  canVerifyEmailWithCode: mockCanVerifyEmailWithCode,
}))

import AppEntryPage from '@/app/home/page'

const mockRedirect = nextNavigationMockFns.mockRedirect

const mockGetSession = authMockFns.mockGetSession

describe('AppEntryPage', () => {
  /**
   * The proxy sends cookie-less requests to /login before this route renders, so a
   * null session here is always a stale cookie. Redirecting to /login would be
   * bounced back by the proxy's presence-only cookie check, looping forever.
   */
  it('sends a stale-cookie viewer to the recovery surface, never back to login', async () => {
    mockGetSession.mockResolvedValue(null)

    await expect(AppEntryPage()).rejects.toThrow('NEXT_REDIRECT:/workspace')
    expect(mockRedirect).not.toHaveBeenCalledWith('/login')
    expect(mockResolveAppEntryPath).not.toHaveBeenCalled()
  })

  describe('someone with an unverified email', () => {
    const VERIFY = '/verify?sendCode=true&redirectAfter=%2Fworkspace%2Fws&skippable=true'

    function signedIn(secondsAgo: number, extra: Record<string, unknown> = {}) {
      mockResolveAppEntryPath.mockResolvedValue('/workspace/ws')
      mockCanVerifyEmailWithCode.mockReturnValue(true)
      mockGetSession.mockResolvedValue({
        user: { id: 'user-1', email: 'member@example.com', emailVerified: false },
        session: { id: 'session-1', createdAt: new Date(Date.now() - secondsAgo * 1000), ...extra },
      })
    }

    it('is offered a code, with a skip, right after signing in', async () => {
      signedIn(5)
      await expect(AppEntryPage()).rejects.toThrow(`NEXT_REDIRECT:${VERIFY}`)
    })

    it('goes straight in when opening the app later', async () => {
      signedIn(600)
      await expect(AppEntryPage()).rejects.toThrow('NEXT_REDIRECT:/workspace/ws')
    })

    it('goes straight in where codes cannot be sent, or when an admin is impersonating', async () => {
      signedIn(5)
      mockCanVerifyEmailWithCode.mockReturnValue(false)
      await expect(AppEntryPage()).rejects.toThrow('NEXT_REDIRECT:/workspace/ws')
      signedIn(5, { impersonatedBy: 'admin-1' })
      await expect(AppEntryPage()).rejects.toThrow('NEXT_REDIRECT:/workspace/ws')
    })
  })
})
