import type { ReactElement } from 'react'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/app/(auth)/components/oauth-provider-checker', () => ({
  getOAuthProviderStatus: async () => ({
    githubAvailable: false,
    googleAvailable: false,
    microsoftAvailable: false,
  }),
}))

import LoginPage from '@/app/(auth)/login/page'

/** The props the page hands the client form, which decides whether reset is offered. */
async function loginFormProps(): Promise<Record<string, unknown>> {
  const page = (await LoginPage()) as ReactElement<{ children: ReactElement }>
  return page.props.children.props as Record<string, unknown>
}

describe('login page password reset', () => {
  it('withholds the email reset flow when the deployment cannot send email', async () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(false)

    expect((await loginFormProps()).passwordResetAvailable).toBe(false)
  })

  it('offers the email reset flow when an email service is configured', async () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)

    expect((await loginFormProps()).passwordResetAvailable).toBe(true)
  })
})
