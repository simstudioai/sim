/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import {
  apiClientRequestMock,
  apiClientRequestMockFns,
} from '@sim/testing/mocks/api-client-request.mock'
import { authClientMock, authClientMockFns } from '@sim/testing/mocks/auth-client.mock'
import { libDesktopMock } from '@sim/testing/mocks/lib-desktop.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/api/client/request', () => apiClientRequestMock)
vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('@/lib/desktop', () => libDesktopMock)
const { oauthProviders } = vi.hoisted(() => ({
  oauthProviders: {} as Record<string, { services: Record<string, unknown> }>,
}))
vi.mock('@/lib/oauth', () => ({ OAUTH_PROVIDERS: oauthProviders }))

import { useConnectOAuthService, useOAuthConnections } from '@/hooks/queries/oauth/connections'

describe('useOAuthConnections', () => {
  afterEach(() => {
    for (const key of Object.keys(oauthProviders)) delete oauthProviders[key]
  })

  it('never marks a token-only service connected from a sign-in account sharing its prefix', async () => {
    oauthProviders['github-token'] = {
      services: {
        'github-token': {
          name: 'GitHub',
          providerId: 'github-token',
          serviceAccountProviderId: 'github-service-account',
          authType: 'service_account',
          scopes: [],
        },
      },
    }
    oauthProviders.dub = {
      services: { dub: { name: 'Dub', providerId: 'dub', scopes: [] } },
    }
    apiClientRequestMockFns.mockRequestJson.mockResolvedValue({
      connections: [
        {
          provider: 'github',
          baseProvider: 'github',
          featureType: 'default',
          isConnected: true,
          scopes: ['read:user'],
          lastConnected: '2026-11-01T00:00:00.000Z',
          accounts: [{ id: 'sign-in', name: 'octo (GitHub)' }],
        },
        {
          provider: 'dub-legacy',
          baseProvider: 'dub',
          featureType: 'default',
          isConnected: true,
          scopes: [],
          lastConnected: '2026-11-01T00:00:00.000Z',
          accounts: [{ id: 'dub-account', name: 'Dub' }],
        },
      ],
    })
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })
    const container = document.createElement('div')
    const root = createRoot(container)
    let services: ReturnType<typeof useOAuthConnections>['data']
    function Probe() {
      services = useOAuthConnections().data
      return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    await act(async () => {
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>
      )
    })
    await vi.waitFor(() => expect(services).toBeDefined())

    expect(services?.find((service) => service.id === 'github-token')?.isConnected).toBe(false)
    expect(services?.find((service) => service.id === 'dub')?.isConnected).toBe(true)
    act(() => root.unmount())
  })
})

describe('useConnectOAuthService', () => {
  it('fails when Better Auth refuses the link, which it reports without throwing', async () => {
    authClientMockFns.mockClient.oauth2.link.mockResolvedValue({
      data: null,
      error: { message: 'Invalid origin', status: 403, statusText: 'FORBIDDEN' },
    })
    const queryClient = new QueryClient({ defaultOptions: { mutations: { retry: false } } })
    const root = createRoot(document.createElement('div'))
    let connect: ReturnType<typeof useConnectOAuthService>['mutateAsync'] | undefined
    function Probe() {
      connect = useConnectOAuthService().mutateAsync
      return null
    }
    ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
    act(() =>
      root.render(
        <QueryClientProvider client={queryClient}>
          <Probe />
        </QueryClientProvider>
      )
    )

    await act(async () => {
      await expect(
        connect?.({ providerId: 'google-email', callbackURL: 'https://sim.test/integrations' })
      ).rejects.toThrow('Invalid origin')
    })
    act(() => root.unmount())
  })
})
