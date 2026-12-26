/**
 * People share network addresses, and anyone can name anyone's email address. The limits on
 * emailed codes have to let the first verify together and keep the second from getting in their
 * way, without a code becoming easier to guess. Runs the real Better Auth handler with production's
 * limits.
 */

import { db } from '@sim/db'
import { user, verification } from '@sim/db/schema'
import { emailMailerMock, emailMailerMockFns } from '@sim/testing/mocks/email-mailer.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { afterEach, beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { getRedisClient } from '@/lib/core/config/redis'
import { RedisTokenBucket } from '@/lib/core/rate-limiter/storage/redis-token-bucket'

/**
 * Better Auth decides whether to limit requests once, from the environment it loads in. Everything
 * else here loads outside production, where React can render the email.
 */
await vi.hoisted(async () => {
  const { NODE_ENV } = process.env
  Object.assign(process.env, { NODE_ENV: 'production', EMAIL_VERIFICATION_ENABLED: 'true' })
  await import('better-auth')
  Object.assign(process.env, { NODE_ENV })
})

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const PASSWORD = 'Verification-code-limits-fixture-72!'
const MINUTE_MS = 60_000

const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index))

describe('limits on emailed verification codes', () => {
  let auth: typeof import('@/lib/auth/auth').auth
  let emails: string[]
  /** Better Auth counts sign-ups in memory, so no two tests may share an address. */
  let office: string
  let tests = 0
  let addresses = 0
  /** An address nothing else uses, for a client that is not the one under test. */
  const elsewhere = () => {
    addresses += 1
    return `10.${(addresses >> 16) & 255}.${(addresses >> 8) & 255}.${addresses & 255}`
  }

  beforeAll(async () => {
    emailMailerMockFns.mockHasEmailService.mockReturnValue(true)
    ;({ auth } = await import('@/lib/auth/auth'))
  }, 90_000)

  beforeEach(async () => {
    emails = []
    tests += 1
    office = `203.0.113.${tests}`
    emailMailerMockFns.mockSendEmail.mockReset()
    emailMailerMockFns.mockSendEmail.mockResolvedValue({ success: true, message: 'sent' })
    /** The worker's own database: the deployment-wide count must not carry over between tests. */
    await getRedisClient().flushdb()
  })

  afterEach(async () => {
    vi.useRealTimers()
    if (emails.length) await db.delete(user).where(inArray(user.email, emails))
  })

  /** Stops the clock where it is; the returned function moves it to that many minutes later. */
  function freezeClock() {
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    return (minutes: number) => vi.setSystemTime(start + minutes * MINUTE_MS)
  }

  function newEmail() {
    const email = `${generateId()}@verification-code-limits.test`
    emails.push(email)
    return email
  }

  async function unverifiedAccount() {
    const email = newEmail()
    const now = new Date()
    await db.insert(user).values({
      id: generateId(),
      name: 'Verification code limits fixture',
      email,
      emailVerified: false,
      createdAt: now,
      updatedAt: now,
    })
    return email
  }

  const markVerified = (email: string, emailVerified: boolean) =>
    db.update(user).set({ emailVerified }).where(eq(user.email, email))

  function post(path: string, body: object, ip: string, cookie = '') {
    return auth.handler(
      new Request(`http://localhost:3000/api/auth${path}`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'http://localhost:3000',
          'x-forwarded-for': ip,
          cookie,
        },
        body: JSON.stringify(body),
      })
    )
  }
  const requestCode = (email: string, ip: string, cookie?: string) =>
    post('/email-otp/send-verification-otp', { email, type: 'email-verification' }, ip, cookie)
  const enterCode = (email: string, otp: string, ip: string, cookie?: string) =>
    post('/email-otp/verify-email', { email, otp }, ip, cookie)
  const cookiesOf = (response: Response) =>
    response.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')

  async function signUp(ip = elsewhere(), email = newEmail()) {
    const response = await post('/sign-up/email', { email, password: PASSWORD, name: 'F' }, ip)
    expect(response.status).toBe(200)
    return { email, cookie: cookiesOf(response) }
  }

  function codesSentTo(email: string): string[] {
    return emailMailerMockFns.mockSendEmail.mock.calls
      .map(([message]) => message)
      .filter((message) => message.to === email && />\s*\d{6}\s*</.test(message.html))
      .map((message) => />\s*(\d{6})\s*</.exec(message.html)?.[1] ?? 'no code')
  }
  const lastCode = (email: string) => codesSentTo(email).at(-1) ?? 'no code'
  const wrongCode = (email: string) => (lastCode(email) === '000000' ? '111111' : '000000')
  const messageOf = async (response: Response) =>
    ((await response.json()) as { message: string }).message

  /** How many of these wrong codes were compared with a mailed one, rather than refused unseen. */
  async function checked(entries: Promise<Response>[]) {
    const statuses = (await Promise.all(entries)).map((response) => response.status)
    expect(statuses.filter((status) => status !== 400 && status !== 429)).toEqual([])
    return statuses.filter((status) => status === 400).length
  }

  it('lets 25 people behind one address ask for and enter codes at once, and 10 more after', async () => {
    for (const count of [25, 10]) {
      const people = await Promise.all(times(count, unverifiedAccount))
      const requested = await Promise.all(people.map((email) => requestCode(email, office)))
      expect(requested.map((response) => response.status)).toEqual(people.map(() => 200))
      const entered = await Promise.all(
        people.map((email) => enterCode(email, lastCode(email), office))
      )
      expect(entered.map((response) => response.status)).toEqual(people.map(() => 200))
    }
  })

  it.each([
    ['an IPv4 address', () => office],
    ['an IPv6 /64', (guess: number) => `2001:db8:0:1::${(guess + 1).toString(16)}`],
    ['the /64s of one IPv6 /48', (guess: number) => `2001:db8:0:${guess.toString(16)}::1`],
  ])('checks 30 wrong codes at once from %s, then one every two minutes', async (_, ip) => {
    const at = freezeClock()
    const people = await Promise.all(times(20, unverifiedAccount))
    await Promise.all(people.map((email) => requestCode(email, elsewhere())))
    const guesses = (from: number, count: number) =>
      times(count, (guess) => {
        const email = people[(from + guess) % people.length]
        return enterCode(email, wrongCode(email), ip(from + guess))
      })
    expect(await checked(guesses(0, 60))).toBe(30)
    expect((await enterCode(people[0], lastCode(people[0]), ip(0))).status).toBe(429)

    at(2)
    expect(await checked(guesses(60, 5))).toBe(1)
  })

  it.each([
    ['for an address, from browsers that never signed up for it', false],
    ['for an account, from the browser that signed up for it', true],
  ])('checks 5 wrong codes at once and 21 over two hours %s', async (_, known) => {
    const at = freezeClock()
    const { email, cookie } = await signUp()
    const browser = known ? cookie : undefined
    let total = await checked(
      times(10, () => enterCode(email, wrongCode(email), elsewhere(), browser))
    )
    expect(total).toBe(5)
    for (let minute = 3; minute <= 120; minute += 3) {
      at(minute)
      total += await checked(
        times(3, () => enterCode(email, wrongCode(email), elsewhere(), browser))
      )
    }
    expect(total).toBe(21)
  })

  it('checks 30 wrong codes at once from one address for the accounts signed up there', async () => {
    const at = freezeClock()
    const accounts = await Promise.all(times(7, () => signUp()))
    const guesses = () =>
      accounts.flatMap(({ email, cookie }) =>
        times(5, () => enterCode(email, wrongCode(email), office, cookie))
      )
    expect(await checked(guesses())).toBe(30)
    at(6)
    expect(await checked(guesses())).toBe(9)
  })

  it('checks 1,000 wrong codes at once from every browser without its account', async () => {
    /** One check comes back every 3.6 seconds, less than this may take. */
    freezeClock()
    const networks = times(37, (index) => `2001:db8:${(index + 16).toString(16)}::1`)
    let total = 0
    for (const network of networks) {
      total += await checked(
        times(30, () => enterCode(`${generateId()}@example.test`, '000000', network))
      )
    }
    expect(total).toBe(1000)

    const { email, cookie } = await signUp()
    expect((await enterCode(email, lastCode(email), office)).status).toBe(429)
    expect((await enterCode(email, lastCode(email), office, cookie)).status).toBe(200)
  })

  it('lets people ask for and enter codes after others at their address were limited', async () => {
    const strangers = times(10, () => `${generateId()}@example.test`)
    const guesses = times(40, (guess) => enterCode(strangers[guess % 10], '000000', office))
    expect(await checked(guesses)).toBe(30)
    const requests = times(50, () => requestCode(`${generateId()}@example.test`, office))
    expect((await Promise.all(requests)).map((response) => response.status)).toContain(429)

    const { email, cookie } = await signUp(office)
    expect((await requestCode(email, office, cookie)).status).toBe(200)
    expect(codesSentTo(email)).toHaveLength(2)
    expect((await enterCode(email, lastCode(email), office, cookie)).status).toBe(200)
  })

  it('lets a browser ask for its own code however many others at its address ask for theirs', async () => {
    const at = freezeClock()
    const others = await Promise.all(times(25, () => signUp()))
    /** Spread out, within Better Auth's own limit on calls from one address. */
    for (const [batch, half] of [others.slice(0, 13), others.slice(13)].entries()) {
      at(batch * 0.2)
      const requests = await Promise.all(
        half.flatMap(({ email, cookie }) => times(4, () => requestCode(email, office, cookie)))
      )
      expect(requests.map((response) => response.status)).toEqual(requests.map(() => 200))
    }

    const { email, cookie } = await signUp(office)
    at(0.4)
    expect((await requestCode(email, office, cookie)).status).toBe(200)
  })

  it('refuses a flood of calls from one address before looking up who they are for', async () => {
    const { internalAdapter } = await auth.$context
    const lookups = vi.spyOn(internalAdapter, 'findUserByEmail')
    onTestFinished(() => lookups.mockRestore())
    const calls = await Promise.all(
      times(120, () => enterCode(`${generateId()}@example.test`, '000000', office))
    )
    expect(calls.filter((response) => response.headers.has('X-Retry-After'))).toHaveLength(20)
    expect(lookups).toHaveBeenCalledTimes(100)
  })

  it('lets someone who signs in again go on when others used up an address', async () => {
    const { email } = await signUp(office)
    await checked(times(10, () => enterCode(email, wrongCode(email), elsewhere())))
    const limited = await enterCode(email, lastCode(email), office)
    expect(limited.status).toBe(429)
    expect(await messageOf(limited)).toMatch(
      /^Too many wrong codes\. Sign in again, or try again in/
    )

    const signIn = await post('/sign-in/email', { email, password: PASSWORD }, office)
    expect(signIn.status).toBe(403)
    expect((await enterCode(email, lastCode(email), office, cookiesOf(signIn))).status).toBe(200)
  })

  it('counts a browser by its open session for an account still to be verified', async () => {
    const { email } = await signUp()
    await markVerified(email, true)
    const signIn = await post('/sign-in/email', { email, password: PASSWORD }, office)
    expect(signIn.status).toBe(200)
    const session = cookiesOf(signIn)
    await markVerified(email, false)

    expect((await requestCode(email, office, session)).status).toBe(200)
    await checked(times(10, () => enterCode(email, wrongCode(email), elsewhere())))
    expect((await enterCode(email, lastCode(email), office)).status).toBe(429)
    expect((await enterCode(email, lastCode(email), office, session)).status).toBe(200)
  })

  it.each([
    ['cookie', false],
    ['session', true],
  ])('counts the %s of another account as no browser of this one', async (_, session) => {
    const other = await signUp()
    let browser = other.cookie
    if (session) {
      await markVerified(other.email, true)
      const signIn = await post(
        '/sign-in/email',
        { email: other.email, password: PASSWORD },
        office
      )
      browser = cookiesOf(signIn)
      expect(browser).toContain('session_token')
    }
    const email = await unverifiedAccount()
    await requestCode(email, elsewhere())
    await checked(times(5, () => enterCode(email, wrongCode(email), elsewhere(), browser)))
    const limited = await enterCode(email, lastCode(email), office, browser)
    expect(await messageOf(limited)).toMatch(/^Too many wrong codes\. Sign in again/)
  })

  it('forgets a browser after a day, once its code is entered, and when it signs out', async () => {
    const at = freezeClock()
    const first = await signUp()
    at(25 * 60)
    await requestCode(first.email, elsewhere(), first.cookie)
    await checked(
      times(5, () => enterCode(first.email, wrongCode(first.email), elsewhere(), first.cookie))
    )
    const stale = await enterCode(first.email, wrongCode(first.email), office, first.cookie)
    expect(await messageOf(stale)).toMatch(/^Too many wrong codes\. Sign in again/)

    const second = await signUp()
    const cleared = (response: Response) =>
      response.headers.getSetCookie().some((value) => /verifying_account=;.*Max-Age=0/i.test(value))
    expect(
      cleared(await enterCode(second.email, lastCode(second.email), office, second.cookie))
    ).toBe(true)
    const third = await signUp()
    expect(cleared(await post('/sign-out', {}, office, third.cookie))).toBe(true)
  })

  it('keeps a mailed code working whatever other networks ask for and enter', async () => {
    const { email, cookie } = await signUp(office)
    for (let host = 1; host <= 10; host++) {
      const network = elsewhere()
      await requestCode(email, network)
      await enterCode(email, wrongCode(email), network)
    }
    const beforeOwnRequest = codesSentTo(email)
    expect(beforeOwnRequest).toHaveLength(4)

    expect((await requestCode(email, office, cookie)).status).toBe(200)
    expect(codesSentTo(email)).toHaveLength(5)
    expect(new Set(codesSentTo(email)).size).toBe(1)
    expect((await enterCode(email, beforeOwnRequest[0], office, cookie)).status).toBe(200)
  })

  it('renews a code for an hour at most, then mails a new one', async () => {
    const at = freezeClock()
    const { email, cookie } = await signUp()
    for (const minute of [14, 28, 42, 56]) {
      at(minute)
      expect((await requestCode(email, office)).status).toBe(200)
    }
    expect(new Set(codesSentTo(email)).size).toBe(1)
    const renewed = lastCode(email)

    at(70)
    expect((await requestCode(email, office)).status).toBe(200)
    const replaced = lastCode(email)
    expect(replaced).not.toBe(renewed)
    expect((await enterCode(email, renewed, office, cookie)).status).toBe(400)
    expect((await enterCode(email, replaced, office, cookie)).status).toBe(200)
  })

  it('mails a new code even when the address has had all its mails', async () => {
    const { email, cookie } = await signUp(office)
    for (let request = 0; request < 4; request++) await requestCode(email, office, cookie)
    expect((await requestCode(email, office, cookie)).status).toBe(429)
    await db
      .update(verification)
      .set({ value: `${lastCode(email)}:3` })
      .where(eq(verification.identifier, `email-verification-otp-${email}`))

    expect((await requestCode(email, office, cookie)).status).toBe(200)
    expect(new Set(codesSentTo(email)).size).toBe(2)
    expect((await enterCode(email, lastCode(email), office, cookie)).status).toBe(200)
  })

  it('mails one address five codes, and tells its owner when there will be no more', async () => {
    const { email, cookie } = await signUp(office)
    const own = []
    for (let request = 0; request < 6; request++) own.push(await requestCode(email, office, cookie))
    expect(own.map((response) => response.status)).toEqual([200, 200, 200, 200, 429, 429])
    expect(await messageOf(own[4])).toMatch(
      /^Too many codes requested\. Enter the last one we sent, or/
    )
    expect((await requestCode(email, elsewhere())).status).toBe(200)
    await post('/sign-in/email', { email, password: PASSWORD }, office)
    expect(codesSentTo(email)).toHaveLength(5)
    expect((await enterCode(email, lastCode(email), office, cookie)).status).toBe(200)
  })

  it('does not count a code that could not be mailed', async () => {
    const { email, cookie } = await signUp(office)
    emailMailerMockFns.mockSendEmail.mockResolvedValueOnce({ success: false, message: 'down' })
    await requestCode(email, office, cookie)
    for (let request = 0; request < 4; request++) {
      expect((await requestCode(email, office, cookie)).status).toBe(200)
    }
  })

  it.each([
    ['the account’s browser', true],
    ['another browser', false],
  ])(
    'takes nothing back when a new code for %s fails to mail once all mails are used',
    async (_label, known) => {
      const { email, cookie } = await signUp(office)
      for (let request = 0; request < 4; request++) await requestCode(email, office, cookie)
      await db
        .update(verification)
        .set({ value: `${lastCode(email)}:3` })
        .where(eq(verification.identifier, `email-verification-otp-${email}`))
      emailMailerMockFns.mockSendEmail.mockResolvedValueOnce({ success: false, message: 'down' })
      await (known ? requestCode(email, office, cookie) : requestCode(email, elsewhere()))
      expect(codesSentTo(email)).toHaveLength(6)

      expect((await requestCode(email, office, cookie)).status).toBe(429)
    }
  )

  it('neither mails nor accepts a code for an account that is already verified', async () => {
    const { email, cookie } = await signUp()
    await markVerified(email, true)

    const right = await enterCode(email, lastCode(email), office, cookie)
    expect(right.status).toBe(400)
    expect(cookiesOf(right)).not.toContain('session_token')
    expect((await requestCode(email, office, cookie)).status).toBe(200)
    expect((await requestCode(email, elsewhere())).status).toBe(200)
    expect(codesSentTo(email)).toHaveLength(1)
  })

  it('answers the same for an address with an account, one without, and one verified', async () => {
    const answers = async (email: string, network: string) => {
      const seen: unknown[] = []
      const record = async (response: Response) =>
        seen.push({
          status: response.status,
          headers: [...response.headers.keys()],
          body: await response.json(),
        })
      for (let request = 0; request < 5; request++) {
        await record(await requestCode(email, `${network}.1`))
      }
      for (let guess = 1; guess <= 6; guess++) {
        await record(await enterCode(email, wrongCode(email), `${network}.${guess}`))
      }
      await db
        .update(verification)
        .set({ expiresAt: new Date(Date.now() - 1000) })
        .where(eq(verification.identifier, `email-verification-otp-${email}`))
      await record(await enterCode(email, lastCode(email), `${network}.7`))
      return seen
    }
    const verified = await unverifiedAccount()
    await markVerified(verified, true)

    const none = await answers(`${generateId()}@verification-code-limits.test`, '192.0.2')
    expect(none).toContainEqual(expect.objectContaining({ status: 429 }))
    expect(await answers(await unverifiedAccount(), '192.0.3')).toEqual(none)
    expect(await answers(verified, '192.0.4')).toEqual(none)
  })

  it('gives a sign-up for an address that has an account the same cookie, which lifts no limit', async () => {
    const first = await signUp(office)
    const again = await post(
      '/sign-up/email',
      { email: first.email, password: `${PASSWORD}-other`, name: 'Fixture' },
      office
    )
    expect(again.status).toBe(200)
    const cookie = cookiesOf(again)
    expect(cookie.split('=')[0]).toBe(first.cookie.split('=')[0])
    expect(decodeURIComponent(cookie)).toHaveLength(decodeURIComponent(first.cookie).length)

    const guesses = times(10, () =>
      enterCode(first.email, wrongCode(first.email), elsewhere(), cookie)
    )
    expect(await checked(guesses)).toBe(5)
  })

  it('mails three notices an hour about sign-ups for an address that has an account', async () => {
    const email = await unverifiedAccount()
    for (let attempt = 0; attempt < 6; attempt++) await signUp(elsewhere(), email)
    const notices = emailMailerMockFns.mockSendEmail.mock.calls.filter(
      ([message]) => message.to === email
    )
    expect(notices).toHaveLength(3)
  })

  it('checks no code while the counts cannot be read, and still mails one at sign-up', async () => {
    const unreadable = vi
      .spyOn(RedisTokenBucket.prototype, 'consumeTokensAtomically')
      .mockRejectedValue(new Error('Connection is closed.'))
    onTestFinished(() => unreadable.mockRestore())
    const { email, cookie } = await signUp(office)
    expect(codesSentTo(email)).toHaveLength(1)
    expect((await requestCode(email, office, cookie)).status).toBe(429)
    expect((await enterCode(email, lastCode(email), office, cookie)).status).toBe(429)

    unreadable.mockRestore()
    expect((await enterCode(email, lastCode(email), office, cookie)).status).toBe(200)
  })
})
