/** @vitest-environment jsdom */

import { act } from 'react'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('next/navigation', () => nextNavigationMock)

import {
  DEFAULT_POST_AUTH_ROUTE,
  POST_AUTH_REDIRECT_STORAGE_KEY,
  VERIFY_FROM_SIGNUP_ROUTE,
} from '@/app/(auth)/auth-redirect'
import { useVerification } from '@/app/(auth)/verify/use-verification'

const mocks = {
  verify: authClientMockFns.mockClient.emailOtp.verifyEmail,
  resend: authClientMockFns.mockClient.emailOtp.sendVerificationOtp,
  getSession: authClientMockFns.mockClient.getSession,
}

function useTestVerification() {
  return useVerification({
    hasEmailService: true,
    isProduction: true,
    isEmailVerificationEnabled: true,
  })
}

const otherAccount = {
  data: { user: { email: 'other@example.com', emailVerified: true } },
  refetch: vi.fn(),
}

let root: Root
function renderVerification() {
  const result = { current: undefined as ReturnType<typeof useVerification> | undefined }
  function Harness() {
    result.current = useTestVerification()
    return null
  }
  const render = () => act(() => root.render(<Harness />))
  render()
  return {
    /** Renders again, as when the session the browser holds has changed. */
    rerender: render,
    get current() {
      return result.current!
    },
  }
}

const realLocation = window.location

/** jsdom performs no navigation, so a stub records where the page goes. */
function stubLocation() {
  const location = { href: realLocation.href, origin: realLocation.origin }
  Object.defineProperty(window, 'location', { configurable: true, value: location })
  return location
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  sessionStorage.clear()
  vi.clearAllMocks()
  nextNavigationMockFns.mockUseSearchParams.mockReturnValue(new URLSearchParams())
  authClientMockFns.mockUseSession.mockReturnValue({
    data: { user: { email: 'member@example.com', emailVerified: false } },
    refetch: vi.fn(),
  })
  mocks.verify.mockResolvedValue({})
  mocks.resend.mockResolvedValue({})
})

afterEach(() => {
  act(() => root.unmount())
  Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
  document.body.innerHTML = ''
  vi.clearAllTimers()
  vi.useRealTimers()
  sessionStorage.clear()
})

describe('verification after opening an enrollment in a new tab', () => {
  it('uses the current account over a previous signup address in the tab', async () => {
    sessionStorage.setItem('verificationEmail', 'previous@example.com')
    const result = renderVerification()
    await act(async () => result.current.resendCode())
    expect(mocks.resend).toHaveBeenCalledWith({
      email: 'member@example.com',
      type: 'email-verification',
    })
  })
})

describe('verification offered to someone who just signed in', () => {
  it('lets them skip to where they were going', async () => {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true', redirectAfter: '/workspace/ws', skippable: 'true' })
    )
    expect(renderVerification().current.skipTo).toBe('/workspace/ws')
  })

  it('skips to the app entry, never to an unsafe destination', async () => {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({
        sendCode: 'true',
        redirectAfter: 'https://evil.test',
        skippable: 'true',
      })
    )
    expect(renderVerification().current.skipTo).toBe(DEFAULT_POST_AUTH_ROUTE)
  })

  it('skips to the app entry once another tab signs in to a different account', async () => {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true', redirectAfter: '/workspace/ws', skippable: 'true' })
    )
    const result = renderVerification()
    await act(async () => {})
    authClientMockFns.mockUseSession.mockReturnValue({
      data: { user: { email: 'other@example.com', emailVerified: false } },
      refetch: vi.fn(),
    })
    result.rerender()
    expect(result.current.skipTo).toBe(DEFAULT_POST_AUTH_ROUTE)
  })

  it('offers no skip where a verified email is required, or to someone not signed in', async () => {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true', redirectAfter: '/workspace/ws' })
    )
    expect(renderVerification().current.skipTo).toBeNull()
    act(() => root.unmount())
    root = createRoot(document.body.appendChild(document.createElement('div')))
    authClientMockFns.mockUseSession.mockReturnValue({ data: null, refetch: vi.fn() })
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true', redirectAfter: '/workspace/ws', skippable: 'true' })
    )
    expect(renderVerification().current.skipTo).toBeNull()
  })
})

describe('verification opened for a signed-in account nothing sent a code to', () => {
  it('sends one code as the page opens', async () => {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true', redirectAfter: '/credential-groups/g/connect' })
    )
    const result = renderVerification()
    await act(async () => {})
    expect(mocks.resend).toHaveBeenCalledTimes(1)
    expect(mocks.resend).toHaveBeenCalledWith({
      email: 'member@example.com',
      type: 'email-verification',
    })
    expect(result.current.resendCountdown).toBe(30)
  })

  it('never sends the code to an address left in the tab by an earlier signup', async () => {
    sessionStorage.setItem('verificationEmail', 'previous@example.com')
    authClientMockFns.mockUseSession.mockReturnValue({ data: null, refetch: vi.fn() })
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true' })
    )
    const result = renderVerification()
    await act(async () => {})
    expect(mocks.resend).not.toHaveBeenCalled()
    expect(result.current.resendCountdown).toBe(0)
  })

  it('sends nothing when the account is already verified, and goes on to the destination', async () => {
    authClientMockFns.mockUseSession.mockReturnValue({
      data: { user: { email: 'member@example.com', emailVerified: true } },
      refetch: vi.fn(),
    })
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true', redirectAfter: '/chat/support' })
    )
    const location = stubLocation()
    const result = renderVerification()
    await act(async () => {})
    expect(mocks.resend).not.toHaveBeenCalled()
    expect(location.href).toBe('/chat/support')
    expect(result.current.status).toBe('verified')
  })

  it('stays when another tab signs in to a different, verified account', async () => {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true', redirectAfter: '/chat/support' })
    )
    const location = stubLocation()
    const openedAt = location.href
    const result = renderVerification()
    await act(async () => {})
    authClientMockFns.mockUseSession.mockReturnValue(otherAccount)
    result.rerender()
    await act(async () => {})
    expect(location.href).toBe(openedAt)
  })

  it('sends nothing on the signup route, which carries no sendCode', async () => {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URL(VERIFY_FROM_SIGNUP_ROUTE, 'http://localhost').searchParams
    )
    const result = renderVerification()
    await act(async () => {})
    expect(mocks.resend).not.toHaveBeenCalled()
    expect(result.current.resendCountdown).toBe(0)
  })
})

describe('a signup whose browser another tab signed in to a different, verified account', () => {
  beforeEach(() => {
    sessionStorage.setItem('verificationEmail', 'Member@example.com')
    sessionStorage.setItem(POST_AUTH_REDIRECT_STORAGE_KEY, '/invite/for-the-new-member')
    authClientMockFns.mockUseSession.mockReturnValue(otherAccount)
  })

  it('keeps the new member’s destination for them as the page opens', async () => {
    const location = stubLocation()
    const openedAt = location.href
    renderVerification()
    await act(async () => {})
    expect(location.href).toBe(openedAt)
    expect(sessionStorage.getItem(POST_AUTH_REDIRECT_STORAGE_KEY)).toBe(
      '/invite/for-the-new-member'
    )
  })

  it.each([
    ['', {}, DEFAULT_POST_AUTH_ROUTE],
    [
      ' through two-factor',
      { data: { twoFactorRedirect: true } },
      `/two-factor?callbackUrl=${encodeURIComponent(DEFAULT_POST_AUTH_ROUTE)}`,
    ],
  ])(
    'takes the other account to the default page%s and drops the destination',
    async (_, accepted, next) => {
      mocks.verify.mockResolvedValue(accepted)
      const location = stubLocation()
      const result = renderVerification()
      act(() => result.current.handleOtpChange('123456'))
      await act(() => vi.advanceTimersByTimeAsync(1_300))
      expect(mocks.verify).toHaveBeenCalledWith({ email: 'other@example.com', otp: '123456' })
      expect(location.href).toBe(next)
      expect(sessionStorage.getItem(POST_AUTH_REDIRECT_STORAGE_KEY)).toBeNull()
    }
  )

  it('keeps the new member’s destination when a code is refused', async () => {
    mocks.verify.mockResolvedValue({ error: { code: 'INVALID_OTP' } })
    mocks.getSession.mockResolvedValue(otherAccount)
    const location = stubLocation()
    const openedAt = location.href
    const result = renderVerification()
    act(() => result.current.handleOtpChange('123456'))
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(result.current.status).toBe('error')
    expect(location.href).toBe(openedAt)
  })
})

describe('a right code whose new session is refused', () => {
  const refusal = { code: 'SSO_REQUIRED', message: 'Your organization requires single sign-on.' }

  async function enterCode() {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ redirectAfter: '/chat/support' })
    )
    mocks.verify.mockResolvedValue({ error: refusal })
    const location = stubLocation()
    const openedAt = location.href
    const result = renderVerification()
    act(() => result.current.handleOtpChange('123456'))
    await act(() => vi.advanceTimersByTimeAsync(300))
    return { result, location, openedAt }
  }

  it('goes on to the destination when the open session now reads as verified', async () => {
    mocks.getSession.mockResolvedValue({
      data: { user: { email: 'member@example.com', emailVerified: true } },
    })
    const { result, location } = await enterCode()
    expect(location.href).toBe('/chat/support')
    expect(result.current.status).toBe('verified')
    /** Read from the database, and without extending a session the policy would refuse. */
    expect(mocks.getSession).toHaveBeenCalledWith({
      query: { disableCookieCache: true, disableRefresh: true },
    })
  })

  it.each([
    ['there is no open session', { data: null }],
    ['the open session belongs to another account', otherAccount],
    [
      'the session cannot be read',
      { data: null, error: { status: 500, statusText: 'Internal Server Error' } },
    ],
  ])('explains the refusal and stays when %s', async (_, session) => {
    mocks.getSession.mockResolvedValue(session)
    const { result, location, openedAt } = await enterCode()
    expect(location.href).toBe(openedAt)
    expect(result.current.errorMessage).toBe(refusal.message)
  })
})

describe('a provider sign-in waiting for its email to be verified', () => {
  const destination = '/desktop/auth?state=s&port=1'
  const waiting = { email: 'member@example.com', type: 'email-verification' }

  beforeEach(() => {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({
        sendCode: 'true',
        redirectAfter: destination,
        email: 'member@example.com',
      })
    )
    authClientMockFns.mockUseSession.mockReturnValue({ data: null, refetch: vi.fn() })
  })

  it('sends one code to its address once the session is known, whoever is signed in here', async () => {
    authClientMockFns.mockUseSession.mockReturnValue({
      data: null,
      isPending: true,
      refetch: vi.fn(),
    })
    const result = renderVerification()
    await act(async () => {})
    expect(mocks.resend).not.toHaveBeenCalled()

    authClientMockFns.mockUseSession.mockReturnValue(otherAccount)
    result.rerender()
    await act(async () => {})
    expect(mocks.resend.mock.calls).toEqual([[waiting]])
    expect(result.current).toMatchObject({ isSignInWaiting: true, hasAccount: false })
  })

  it('takes the account to the destination of the sign-in after the right code', async () => {
    const location = stubLocation()
    const result = renderVerification()
    await act(async () => {})
    act(() => result.current.handleOtpChange('123456'))
    await act(() => vi.advanceTimersByTimeAsync(1_300))
    expect(mocks.verify).toHaveBeenCalledWith({ email: 'member@example.com', otp: '123456' })
    expect(location.href).toBe(destination)
  })

  it.each([
    [destination, `/login?${new URLSearchParams({ callbackUrl: destination })}`],
    ['/invite/i1', '/login?invite_flow=true&callbackUrl=%2Finvite%2Fi1'],
    ['https://elsewhere.test/', '/login'],
  ])('starts over at sign-in still headed for %s when that is safe', (redirectAfter, href) => {
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true', redirectAfter, email: 'member@example.com' })
    )
    expect(renderVerification().current.signInHref).toBe(href)
  })

  it('says the address may not sign in instead of blaming a right code', async () => {
    const message = 'Access restricted. Please contact your administrator.'
    mocks.verify.mockResolvedValue({ error: { code: 'ACCESS_RESTRICTED', message } })
    const result = renderVerification()
    await act(async () => {})
    act(() => result.current.handleOtpChange('123456'))
    await act(() => vi.advanceTimersByTimeAsync(300))
    expect(result.current.errorMessage).toBe(message)
  })
})

it('ignores an email in the link that is not an address', async () => {
  authClientMockFns.mockUseSession.mockReturnValue({ data: null, refetch: vi.fn() })
  nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
    new URLSearchParams({ sendCode: 'true', email: 'Call this number to unlock your account' })
  )
  const result = renderVerification()
  await act(async () => {})
  expect(result.current).toMatchObject({ email: '', isSignInWaiting: false })
  expect(mocks.resend).not.toHaveBeenCalled()
})
