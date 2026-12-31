/**
 * @vitest-environment jsdom
 */
import { act, type ReactNode } from 'react'
import { ssoClient } from '@better-auth/sso/client'
import { jsonResponse } from '@sim/testing/helpers/http'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { envMockFns, resetEnvMock } from '@sim/testing/mocks/env.mock'
import { nextNavigationMock, nextNavigationMockFns } from '@sim/testing/mocks/next-navigation.mock'
import { createAuthClient } from 'better-auth/react'
import { createRoot } from 'react-dom/client'
import { renderToString } from 'react-dom/server'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)

vi.mock('next/navigation', () => nextNavigationMock)

vi.mock('@/lib/auth/client', () => authClientMock)

vi.mock('@/app/(auth)/components', () => ({
  AuthLegalFooter: () => null,
  AuthFormMessage: ({ children }: { children?: ReactNode }) => <div>{children}</div>,
  AuthSubmitButton: ({
    children,
    disabled = false,
    loading = false,
    loadingLabel,
  }: {
    children?: ReactNode
    disabled?: boolean
    loading?: boolean
    loadingLabel: string
  }) => (
    <button type='submit' disabled={disabled || loading}>
      {loading ? loadingLabel : children}
    </button>
  ),
}))

import SSOForm from '@/ee/sso/components/sso-form'

const mockUseSearchParams = nextNavigationMockFns.mockUseSearchParams
envMockFns.getEnv.mockReturnValue('true')
afterAll(resetEnvMock)

function renderFirstFrame(search: string): string {
  mockUseSearchParams.mockReturnValue(new URLSearchParams(search))
  return renderToString(<SSOForm registrationDisabled={false} emailPasswordEnabled />)
}

/**
 * `renderToString` produces the markup of the first frame with no effects run,
 * which is exactly the window in which a callback URL seeded from an effect is
 * still the app-entry default.
 */
describe('SSOForm callback URL', () => {
  beforeEach(() => {
    mockUseSearchParams.mockReset()
  })

  it('rejects an off-origin callbackUrl and falls back to the app entry', () => {
    const html = renderFirstFrame('callbackUrl=https://evil.example.com/steal')

    expect(html).not.toContain('evil.example.com')
    expect(html).toContain(`/login?callbackUrl=${encodeURIComponent('/home')}`)
  })
})

describe('SSOForm desktop sign-in', () => {
  const SAML_URL =
    'https://idp.example.com/saml?SAMLRequest=fZJ%2Bb%2F8%3D&RelayState=r%201&Signature=a%2Bb%3D'
  const OIDC_URL = 'https://idp.example.com/authorize?state=s1&login_hint=ana%40example.com'
  const realLocation = window.location

  afterEach(() => {
    Object.defineProperty(window, 'location', { configurable: true, value: realLocation })
  })

  /**
   * Submits the form through the real Better Auth client, whose own success hook does the
   * navigating, and returns where the page was sent. jsdom performs no navigation, so the location
   * is swapped for a stub.
   */
  async function submitAndReadDestination(providerUrl: string): Promise<string> {
    const location = { href: 'https://sim.test/sso', origin: 'https://sim.test' }
    Object.defineProperty(window, 'location', { configurable: true, value: location })
    const realClient = createAuthClient({
      baseURL: 'https://sim.test',
      plugins: [ssoClient()],
      fetchOptions: {
        customFetchImpl: async () => jsonResponse({ url: providerUrl, redirect: true }),
      },
    })
    authClientMockFns.mockClient.signIn.sso.mockImplementationOnce(
      (input: Parameters<typeof realClient.signIn.sso>[0]) => realClient.signIn.sso(input)
    )
    apiClientRequestMockFns.mockRequestJson.mockResolvedValueOnce({ providerId: 'acme' })
    mockUseSearchParams.mockReturnValue(new URLSearchParams('email=ana@example.com'))

    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    act(() => root.render(<SSOForm registrationDisabled={false} emailPasswordEnabled />))
    act(() => container.querySelector('form')?.requestSubmit())
    await act(() => vi.waitFor(() => expect(location.href).not.toBe('https://sim.test/sso')))
    act(() => root.unmount())
    container.remove()
    return location.href
  }

  it.each([
    ['adds the email to a SAML URL', SAML_URL, `${SAML_URL}&login_hint=ana%40example.com`],
    ['leaves an OIDC URL that already carries one as it is', OIDC_URL, OIDC_URL],
  ])('%s in the desktop app', async (_case, providerUrl, destination) => {
    vi.stubGlobal('simDesktop', {})
    expect(await submitAndReadDestination(providerUrl)).toBe(destination)
  })

  it('does not send the email to a SAML provider from a browser', async () => {
    expect(await submitAndReadDestination(SAML_URL)).toBe(SAML_URL)
  })
})
