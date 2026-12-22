import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

import { resolveEmailVerificationRoute } from '@/lib/auth/email-verification-route'

afterEach(() => {
  resetEnvMock()
  resetEnvFlagsMock()
})

it('offers no code where email sign-in, which the code goes through, is off', async () => {
  emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
  setEnv({ GOOGLE_CLIENT_ID: 'client', GOOGLE_CLIENT_SECRET: 'secret' })
  setEnvFlags({ isEmailVerificationEnabled: true, registrationMode: 'open' })
  expect(await resolveEmailVerificationRoute('visitor@example.com')).toEqual({ kind: 'code' })

  setEnvFlags({ registrationMode: 'no-email' })
  expect(await resolveEmailVerificationRoute('visitor@example.com')).toEqual({
    kind: 'sign_in',
    providers: 'Google',
  })
})
