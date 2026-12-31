/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { jsonResponse } from '@sim/testing/helpers/http'
import { authClientMock } from '@sim/testing/mocks/auth-client.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('@/hooks/queries/github-stars', () => ({ useGitHubStars: () => ({ data: 0 }) }))

import ChatClient from '@/app/(interfaces)/chat/[identifier]/chat'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('a chat that needs a verified email', () => {
  it('sends the visitor to verify and back to the same chat', async () => {
    vi.stubGlobal('fetch', async () =>
      jsonResponse(
        {
          error: 'auth_required_verified_email',
          code: 'AUTH_REQUIRED_VERIFIED_EMAIL',
          emailVerification: { email: 'visitor@example.com', route: { kind: 'code' } },
        },
        401
      )
    )
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <ChatClient identifier='support' />
        </QueryClientProvider>
      )
    )

    const destination = `/verify?sendCode=true&redirectAfter=${encodeURIComponent('/chat/support')}`
    await vi.waitFor(() =>
      expect(container.querySelector(`a[href="${destination}"]`)).not.toBeNull()
    )
  })
})
