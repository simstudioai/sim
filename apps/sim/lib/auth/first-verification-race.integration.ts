import { db } from '@sim/db'
import { oauthTokenFamily, session, twoFactor, user } from '@sim/db/schema'
import { emailMailerMock } from '@sim/testing/mocks/email-mailer.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { auth } from '@/lib/auth/auth'
import { TWO_FACTOR_ISSUER } from '@/lib/auth/constants'
import { createDesktopHandoffToken } from '@/lib/auth/desktop-handoff'
import {
  firstVerificationHarness,
  holdNextSessionCreation,
  holdTable,
  PASSWORD,
  waitForLockWaits,
} from '@/lib/auth/first-verification.test-helpers'
import { mintEnrollment } from '@/lib/auth/two-factor/codes'

/** A deployment that does not verify email, where an unverified account can sign in with a password. */
vi.hoisted(() => {
  Object.assign(process.env, {
    GOOGLE_CLIENT_ID: 'google-client',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    MICROSOFT_CLIENT_ID: 'microsoft-client',
    MICROSOFT_CLIENT_SECRET: 'microsoft-secret',
    SSO_ENABLED: 'true',
    TRUSTED_ORIGINS: 'https://idp.first-verification.test',
  })
})

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

/**
 * A sign-in that has already accepted the earlier person when the owner's verification commits: it
 * waits where it creates its session while the owner proves the address, then goes on.
 */
describe('a sign-in under way when the email is first verified', () => {
  const h = firstVerificationHarness()
  const { browser, newEmail, userIdOf, vouched } = h

  beforeAll(() => h.setUp(auth), 90_000)
  beforeEach(h.resetMail)
  afterEach(h.removeAccounts)
  afterAll(h.tearDown)

  interface UnderWay {
    email: string
    id: string
    /** Finishes the sign-in that has already accepted the earlier person. */
    finish: () => Promise<unknown>
  }

  /** An account the earlier person signed up for with a password, and is signed in to. */
  async function passwordAccount() {
    const email = newEmail()
    await browser().signUp(email, PASSWORD)
    return { email, id: await userIdOf(email) }
  }

  const signIns: Array<[string, () => Promise<UnderWay>]> = [
    [
      'with a password',
      async () => {
        const account = await passwordAccount()
        const signingIn = browser()
        return { ...account, finish: () => signingIn.signIn(account.email, PASSWORD) }
      },
    ],
    [
      'with Microsoft',
      async () => {
        const email = newEmail()
        const identity = { sub: generateId(), email }
        await browser().signInWith('microsoft', identity)
        const signingIn = browser()
        return {
          email,
          id: await userIdOf(email),
          finish: () => signingIn.signInWith('microsoft', identity),
        }
      },
    ],
    [
      'with single sign-on',
      async () => {
        const account = await passwordAccount()
        const signingIn = browser()
        const identity = { sub: generateId(), email: account.email }
        return { ...account, finish: () => signingIn.signInWith(h.ssoProviderId, identity) }
      },
    ],
    [
      'with a second factor',
      async () => {
        const account = await passwordAccount()
        const enrollment = await mintEnrollment({
          key: (await auth.$context).secretConfig,
          issuer: TWO_FACTOR_ISSUER,
          accountName: account.email,
        })
        await db
          .insert(twoFactor)
          .values({ id: generateId(), userId: account.id, verified: true, ...enrollment.stored })
        await db.update(user).set({ twoFactorEnabled: true }).where(eq(user.id, account.id))
        const signingIn = browser()
        expect(await (await signingIn.signIn(account.email, PASSWORD)).json()).toMatchObject({
          twoFactorRedirect: true,
        })
        const [code] = enrollment.backupCodes
        return {
          ...account,
          finish: () => signingIn.send('/two-factor/verify-backup-code', { code }),
        }
      },
    ],
    [
      'into the desktop app',
      async () => {
        const account = await passwordAccount()
        const [open] = await db.select().from(session).where(eq(session.userId, account.id))
        const authorizing = { userId: account.id, sessionId: open.id, createdAt: open.createdAt }
        return { ...account, finish: () => createDesktopHandoffToken(authorizing) }
      },
    ],
  ]

  it.each(signIns)('opens no session %s', async (_, start) => {
    const { email, id, finish } = await start()

    const held = await holdNextSessionCreation(auth, id)
    const underWay = finish().catch((error: unknown) => error)
    const owner = browser()
    try {
      await held.reached()
      await owner.signInWith('google', { sub: generateId(), email, ...vouched.google })
    } finally {
      held.release()
      await underWay
    }

    expect(await owner.session()).toMatchObject({ id, emailVerified: true })
    expect(await db.$count(session, eq(session.userId, id))).toBe(1)
  })

  it('lets a desktop sign-in handed over just before the verification open nothing', async () => {
    const { email, id } = await passwordAccount()
    const [open] = await db.select().from(session).where(eq(session.userId, id))
    const token = await createDesktopHandoffToken({
      userId: id,
      sessionId: open.id,
      createdAt: open.createdAt,
    })

    await browser().signInWith('google', { sub: generateId(), email, ...vouched.google })

    const desktop = browser()
    expect((await desktop.send('/one-time-token/verify', { token })).status).toBe(400)
    expect(await desktop.session()).toBeNull()
  })

  it('opens no session for a sign-in that reaches it while the verification commits', async () => {
    const { email, id } = await passwordAccount()
    const signingIn = browser()

    /** Stops the verification partway, holding the account's row, until released. */
    const held = await holdTable(oauthTokenFamily)
    const owner = browser()
    const proving = owner.signInWith('google', { sub: generateId(), email, ...vouched.google })
    let underWay: Promise<unknown> = Promise.resolve()
    try {
      await waitForLockWaits(1)
      underWay = signingIn.signIn(email, PASSWORD)
      await waitForLockWaits(2)
    } finally {
      await held.release()
      await Promise.allSettled([proving, underWay])
    }

    expect(await owner.session()).toMatchObject({ id, emailVerified: true })
    expect(await db.$count(session, eq(session.userId, id))).toBe(1)
  })
})
