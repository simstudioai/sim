import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing/mocks/env-flags.mock'
import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)

import type { AccessControlConfig } from '@/lib/auth/access-control'
import { assertSessionAdmitted } from '@/lib/auth/sign-in-admission'

const allowlist: AccessControlConfig = {
  blockedSignupDomains: [],
  blockedEmails: [],
  allowedLoginEmails: ['member@example.com'],
  allowedLoginDomains: [],
  blockedEmailMxHosts: [],
}
const member = { email: 'member@example.com', emailVerified: false }
const admitThrough = (path: string | undefined) => () =>
  assertSessionAdmitted(member, { path }, allowlist)

describe('an unverified account on the allowlist', () => {
  it.each([
    ['a second factor', '/two-factor/verify-totp'],
    ['a backup code', '/two-factor/verify-backup-code'],
    ['a changed password', '/change-password'],
    ['an administrator impersonating it', '/admin/impersonate-user'],
    ['the desktop handoff, which has no endpoint', undefined],
  ])('keeps a sign-in that already passed, through %s', (_, path) => {
    expect(admitThrough(path)).not.toThrow()
  })

  it('needs a verified email at an endpoint nobody has considered', () => {
    expect(admitThrough('/sign-in/added-later')).toThrow()
  })
})

describe('what a refused session logs', () => {
  afterEach(resetEnvFlagsMock)

  const signIn = (email: string) => () =>
    assertSessionAdmitted(
      { id: 'user-1', email, emailVerified: email !== member.email },
      { path: '/callback/:id', params: { id: 'microsoft' }, context: {} },
      allowlist
    )

  it('warns about an account that may not sign in, not about one asked for a code', () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    setEnvFlags({ isEmailVerificationEnabled: true, registrationMode: 'open' })
    const { warn } = getMockLogger('SignInAdmission')

    expect(signIn(member.email)).toThrow()
    expect(warn).not.toHaveBeenCalled()

    expect(signIn('outsider@example.com')).toThrow()
    expect(warn.mock.calls).toEqual([[expect.any(String), { userId: 'user-1' }]])
  })
})
