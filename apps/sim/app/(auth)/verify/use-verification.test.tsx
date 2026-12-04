/** @vitest-environment jsdom */

import { act } from 'react'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('next/navigation', () => nextNavigationMock)

import { VERIFY_FROM_SIGNUP_ROUTE } from '@/app/(auth)/auth-redirect'
import { useVerification } from '@/app/(auth)/verify/use-verification'

const mocks = {
  verify: authClientMockFns.mockClient.emailOtp.verifyEmail,
  resend: authClientMockFns.mockClient.emailOtp.sendVerificationOtp,
}

function useTestVerification() {
  return useVerification({
    hasEmailService: true,
    isProduction: true,
    isEmailVerificationEnabled: true,
  })
}

let root: Root
function renderVerification() {
  const result = { current: undefined as ReturnType<typeof useVerification> | undefined }
  function Harness() {
    result.current = useTestVerification()
    return null
  }
  act(() => root.render(<Harness />))
  return {
    get current() {
      return result.current!
    },
  }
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

  it('counts the resend cooldown down from 30 to 0 after a resend', async () => {
    const result = renderVerification()
    expect(result.current.resendCountdown).toBe(0)
    await act(async () => result.current.resendCode())
    expect(result.current.resendCountdown).toBe(30)
    for (let second = 0; second < 30; second += 1) {
      await act(async () => vi.advanceTimersByTime(1000))
    }
    expect(result.current.resendCountdown).toBe(0)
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

  it('sends nothing when the account is already verified', async () => {
    authClientMockFns.mockUseSession.mockReturnValue({
      data: { user: { email: 'member@example.com', emailVerified: true } },
      refetch: vi.fn(),
    })
    nextNavigationMockFns.mockUseSearchParams.mockReturnValue(
      new URLSearchParams({ sendCode: 'true' })
    )
    renderVerification()
    await act(async () => {})
    expect(mocks.resend).not.toHaveBeenCalled()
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
