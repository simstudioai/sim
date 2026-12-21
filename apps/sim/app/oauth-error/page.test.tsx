import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

import OAuthErrorPage from '@/app/oauth-error/page'

/**
 * An account someone else opened with this address first has a sign-in method its owner never had,
 * so the page has to name the one way in that works for them.
 */
describe('a provider sign-in to an address that already has an account', () => {
  afterEach(resetEnvFlagsMock)

  const advice = async () => {
    const page = await OAuthErrorPage({
      searchParams: Promise.resolve({ error: 'account_not_linked' }),
    })
    return String(page.props.description)
  }

  it('points to a password reset where one can be emailed and used', async () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    setEnvFlags({ registrationMode: 'open' })
    expect(await advice()).toContain('Forgot password')
  })

  it.each([
    ['no email can be sent', false, 'open'],
    ['password sign-in is off', true, 'no-email'],
  ] as const)(
    'points to an administrator where %s',
    async (_, hasEmailService, registrationMode) => {
      emailMailerMockFns.mockHasEmailService.mockReturnValue(hasEmailService)
      setEnvFlags({ registrationMode })
      expect(await advice()).not.toContain('Forgot password')
      expect(await advice()).toContain('administrator')
    }
  )
})
