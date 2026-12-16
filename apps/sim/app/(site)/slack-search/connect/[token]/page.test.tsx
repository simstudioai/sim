import type { ComponentProps, ReactNode } from 'react'
import { authMockFns } from '@sim/testing'
import { createRouteContext } from '@sim/testing/helpers/http'
import { emcnMock } from '@sim/testing/mocks/emcn.mock'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@sim/emcn-legacy', () => ({
  ...emcnMock,
  ChipLink: ({ children, href }: ComponentProps<'a'>) => <a href={href}>{children}</a>,
}))
vi.mock('@/app/(auth)/components', () => ({
  AuthShell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}))
vi.mock('@/app/(site)/slack-search/connect/[token]/slack-search-onboarding', () => ({
  SlackSearchOnboarding: ({ userId }: { userId: string }) => <div>{userId}</div>,
}))
vi.mock('next/navigation', () => nextNavigationMock)

import SlackSearchOnboardingPage from '@/app/(site)/slack-search/connect/[token]/page'

beforeEach(() => {
  authMockFns.mockGetSession.mockResolvedValue(null)
})

describe('Slack onboarding entry page', () => {
  it('rejects malformed context paths before reading a session', async () => {
    await expect(
      SlackSearchOnboardingPage(createRouteContext({ token: 'invalid' }))
    ).rejects.toThrow('NEXT_NOT_FOUND')
    expect(authMockFns.mockGetSession).not.toHaveBeenCalled()
  })
})
