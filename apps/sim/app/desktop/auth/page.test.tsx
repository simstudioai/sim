import { authMockFns } from '@sim/testing/mocks/auth.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockCreateDesktopHandoffToken, mockGetOAuthProviderStatus } = vi.hoisted(() => ({
  mockCreateDesktopHandoffToken: vi.fn(),
  mockGetOAuthProviderStatus: vi.fn(),
}))

vi.mock('@/app/(auth)/components/oauth-provider-checker', () => ({
  getOAuthProviderStatus: mockGetOAuthProviderStatus,
}))

vi.mock('@/lib/auth/desktop-handoff', () => ({
  createDesktopHandoffToken: mockCreateDesktopHandoffToken,
}))

vi.mock('next/navigation', () => nextNavigationMock)

vi.mock('next/headers', () => ({
  headers: vi.fn(async () => new Headers()),
}))

import DesktopAuthPage from '@/app/desktop/auth/page'

const mockGetSession = authMockFns.mockGetSession

const VALID_STATE = 'a'.repeat(32)

function pageProps(params: Record<string, string>) {
  return { searchParams: Promise.resolve(params) }
}

describe('DesktopAuthPage', () => {
  beforeEach(() => {
    mockGetSession.mockResolvedValue({ user: { id: 'user-1', email: 'user@example.com' } })
    mockCreateDesktopHandoffToken.mockResolvedValue('tok123456')
    mockGetOAuthProviderStatus.mockResolvedValue({
      githubAvailable: false,
      googleAvailable: true,
      microsoftAvailable: false,
    })
    resetEnvFlagsMock()
  })

  it('rejects a missing/malformed state or missing port without minting a token', async () => {
    const invalid = [
      {},
      { state: 'short', port: '54321' },
      { state: 'bad state!bad state!', port: '54321' },
      { state: VALID_STATE },
      { state: VALID_STATE, port: '80' },
    ]
    for (const params of invalid) {
      const result = await DesktopAuthPage(pageProps(params))
      expect((result as { type: { name: string } }).type.name).toBe('InvalidRequest')
    }
    expect(mockGetSession).not.toHaveBeenCalled()
    expect(mockCreateDesktopHandoffToken).not.toHaveBeenCalled()
  })

  it('redirects a signed-out browser to login with itself as callbackUrl', async () => {
    mockGetSession.mockResolvedValue(null)
    await expect(DesktopAuthPage(pageProps({ state: VALID_STATE, port: '54321' }))).rejects.toThrow(
      `NEXT_REDIRECT:/login?callbackUrl=${encodeURIComponent(
        `/desktop/auth?state=${VALID_STATE}&port=54321`
      )}`
    )
    expect(mockCreateDesktopHandoffToken).not.toHaveBeenCalled()
  })

  it('offers the provider the user picked in the app to a signed-out browser', async () => {
    mockGetSession.mockResolvedValue(null)
    const result = (await DesktopAuthPage(
      pageProps({ state: VALID_STATE, port: '54321', provider: 'google' })
    )) as unknown as { type: { name: string }; props: Record<string, unknown> }
    expect(result.type.name).toBe('ProviderSignIn')
    expect(result.props).toEqual({
      provider: 'google',
      callbackURL: `/desktop/auth?state=${VALID_STATE}&port=54321`,
    })
  })

  it('sends an SSO sign-in to the SSO page, not the generic login', async () => {
    mockGetSession.mockResolvedValue(null)
    setEnvFlags({ isSsoEnabled: true })
    await expect(
      DesktopAuthPage(pageProps({ state: VALID_STATE, port: '54321', provider: 'sso' }))
    ).rejects.toThrow(
      `NEXT_REDIRECT:/sso?callbackUrl=${encodeURIComponent(
        `/desktop/auth?state=${VALID_STATE}&port=54321`
      )}`
    )
  })

  it.each([
    ['an unavailable provider', 'github'],
    ['an unknown provider', 'okta'],
    ['SSO when it is off', 'sso'],
  ])('falls back to the login page for %s', async (_case, provider) => {
    mockGetSession.mockResolvedValue(null)
    await expect(
      DesktopAuthPage(pageProps({ state: VALID_STATE, port: '54321', provider }))
    ).rejects.toThrow('NEXT_REDIRECT:/login?callbackUrl=')
  })

  it('renders the confirm screen for a signed-in browser WITHOUT minting a token', async () => {
    // The gesture gate is the security boundary: state and port are
    // attacker-choosable in a crafted link, so a bare GET must never mint a
    // token — only the client-side Continue click may.
    const result = (await DesktopAuthPage(
      pageProps({ state: VALID_STATE, port: '54321' })
    )) as unknown as {
      type: { name: string }
      props: Record<string, unknown>
    }
    expect(result.type.name).toBe('AuthorizeHandoff')
    expect(result.props).toEqual({
      state: VALID_STATE,
      port: 54321,
      email: 'user@example.com',
    })
    expect(mockCreateDesktopHandoffToken).not.toHaveBeenCalled()
  })

  it('reads the session fresh (bypassing the cookie cache) so it never confirms a dead session', async () => {
    await DesktopAuthPage(pageProps({ state: VALID_STATE, port: '54321' }))
    expect(mockGetSession).toHaveBeenCalledWith(
      expect.objectContaining({ query: { disableCookieCache: true } })
    )
  })
})
