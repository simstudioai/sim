/**
 * Unsubscribe links against real PostgreSQL and the production route (SIM-1646, CASA 2.1.1): a link
 * opts out only its own address, stops working 60 days after it was sent, keeps links mailed before
 * issue times existed working until their fixed cutoff, accepts a mail provider's one-click POST in
 * both encodings RFC 8058 allows, and never writes the token or the address to a log line.
 *
 * Set `UNSUBSCRIBE_LINK_REPORT_PATH` to write each case's request, response and log lines as JSON.
 */
import { writeFileSync } from 'node:fs'
import { db } from '@sim/db'
import { settings, user } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { getAllLoggedCalls } from '@sim/testing/mocks/logger.mock'
import { rateLimiterMock } from '@sim/testing/mocks/rate-limiter.mock'
import { generateId } from '@sim/utils/id'
import { eq, inArray } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { generateUnsubscribeToken } from '@/lib/messaging/email/unsubscribe'
import { GET, POST } from '@/app/api/users/me/settings/unsubscribe/route'

vi.mock('@sim/logger', async () => (await import('@sim/testing/mocks/logger.mock')).loggerMock)
vi.mock('@/lib/core/config/env', async () => (await import('@sim/testing/mocks/env.mock')).envMock)
vi.mock('@/lib/core/rate-limiter', () => rateLimiterMock)

const SECRET = 'unsubscribe-link-integration-secret'
const DAY = 24 * 60 * 60 * 1000
const SENT_AT = Date.parse('2027-01-10T12:00:00Z')
const URL_BASE = 'http://localhost/api/users/me/settings/unsubscribe'
const userId = `unsubscribe-link-${generateId()}`
const email = `${userId}@example.test`
const otherUserId = `unsubscribe-link-other-${generateId()}`
const otherEmail = `${otherUserId}@example.test`

/** A link mailed before issue times existed: `salt:hash:type`. */
function undatedToken(address: string, emailType: string): string {
  const salt = 'a1b2c3d4'
  return `${salt}:${sha256Hex(`${address}:${salt}:${emailType}:${SECRET}`)}:${emailType}`
}

const linkQuery = (token: string, address = email) =>
  `?token=${encodeURIComponent(token)}&email=${encodeURIComponent(address)}`

function oneClick(token: string, encoding: 'urlencoded' | 'multipart') {
  if (encoding === 'urlencoded') {
    return new NextRequest(`${URL_BASE}${linkQuery(token)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
    })
  }
  const form = new FormData()
  form.set('List-Unsubscribe', 'One-Click')
  return new NextRequest(`${URL_BASE}${linkQuery(token)}`, { method: 'POST', body: form })
}

async function preferencesOf(id: string) {
  const [row] = await db
    .select({ emailPreferences: settings.emailPreferences })
    .from(settings)
    .where(eq(settings.userId, id))
  return row?.emailPreferences ?? {}
}

const report: Record<string, unknown>[] = []

async function call(name: string, request: NextRequest, token: string) {
  const handler = request.method === 'GET' ? GET : POST
  const response = await handler(request, {})
  const body = await response.json()
  const logs = getAllLoggedCalls()
  vi.clearAllMocks()
  report.push({
    case: name,
    method: request.method,
    contentType: request.headers.get('content-type'),
    status: response.status,
    body,
    logs,
  })
  const logText = JSON.stringify(logs)
  for (const secret of [token, email, otherEmail]) expect(logText).not.toContain(secret)
  expect(JSON.stringify(body)).not.toContain(token)
  return { status: response.status, body }
}

beforeAll(async () => {
  const now = new Date()
  await db.insert(user).values(
    [
      [userId, email],
      [otherUserId, otherEmail],
    ].map(([id, address]) => ({
      id,
      name: 'Unsubscribe Link',
      email: address,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    }))
  )
})

afterAll(async () => {
  await db.delete(user).where(inArray(user.id, [userId, otherUserId]))
  if (process.env.UNSUBSCRIBE_LINK_REPORT_PATH) {
    writeFileSync(process.env.UNSUBSCRIBE_LINK_REPORT_PATH, JSON.stringify(report, null, 2))
  }
})

beforeEach(async () => {
  resetEnvMock()
  setEnv({ BETTER_AUTH_SECRET: SECRET })
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(SENT_AT)
  await db.delete(settings).where(inArray(settings.userId, [userId, otherUserId]))
})

afterEach(() => {
  vi.useRealTimers()
})

describe('unsubscribe links', () => {
  it('opens the preferences page for a fresh link without echoing its token', async () => {
    const token = generateUnsubscribeToken(email, 'marketing')
    const { status, body } = await call(
      'fresh link, opened in a browser',
      new NextRequest(`${URL_BASE}${linkQuery(token)}`),
      token
    )
    expect(status).toBe(200)
    expect(body).toMatchObject({ success: true, email, emailType: 'marketing' })
  })

  it.each(['urlencoded', 'multipart'] as const)(
    'opts the address out on a one-click POST sent as %s, until day 60',
    async (encoding) => {
      const token = generateUnsubscribeToken(email, 'marketing')
      vi.setSystemTime(SENT_AT + 60 * DAY - 60_000)
      const { status } = await call(
        `one-click POST (${encoding}) on day 59`,
        oneClick(token, encoding),
        token
      )
      expect(status).toBe(200)
      expect(await preferencesOf(userId)).toEqual({ unsubscribeAll: true })
      expect(await preferencesOf(otherUserId)).toEqual({})
    }
  )

  it('refuses a link past 60 days as expired and changes nothing', async () => {
    const token = generateUnsubscribeToken(email, 'marketing')
    vi.setSystemTime(SENT_AT + 60 * DAY)
    for (const [name, request] of [
      ['expired link, opened', new NextRequest(`${URL_BASE}${linkQuery(token)}`)],
      ['expired link, one-click POST', oneClick(token, 'urlencoded')],
    ] as const) {
      const { status, body } = await call(name, request, token)
      expect(status).toBe(400)
      expect(body.error).toContain('expired')
    }
    expect(await preferencesOf(userId)).toEqual({})
  })

  it('refuses a link used for another address or with its date moved', async () => {
    const token = generateUnsubscribeToken(email, 'marketing')
    const [version, issuedAt, ...rest] = token.split(':')
    const redated = [version, String(Number(issuedAt) + (30 * DAY) / 1000), ...rest].join(':')
    for (const [name, request, sent] of [
      [
        'link replayed for another address',
        new NextRequest(`${URL_BASE}${linkQuery(token, otherEmail)}`, {
          method: 'POST',
          headers: { 'content-type': 'application/x-www-form-urlencoded' },
        }),
        token,
      ],
      ['link with its issue time moved', oneClick(redated, 'urlencoded'), redated],
    ] as const) {
      const { status, body } = await call(name, request, sent)
      expect(status).toBe(400)
      expect(body.error).toBe('Invalid unsubscribe link')
    }
    expect(await preferencesOf(userId)).toEqual({})
    expect(await preferencesOf(otherUserId)).toEqual({})
  })

  it('honors a link mailed before issue times existed until March 1, 2027', async () => {
    const token = undatedToken(email, 'updates')
    vi.setSystemTime(Date.parse('2027-02-28T23:59:00Z'))
    const before = await call(
      'undated link before the cutoff',
      oneClick(token, 'urlencoded'),
      token
    )
    expect(before.status).toBe(200)
    expect(await preferencesOf(userId)).toEqual({ unsubscribeAll: true })

    await db.delete(settings).where(eq(settings.userId, userId))
    vi.setSystemTime(Date.parse('2027-03-01T00:00:00Z'))
    const after = await call('undated link at the cutoff', oneClick(token, 'urlencoded'), token)
    expect(after.status).toBe(400)
    expect(after.body.error).toContain('expired')
    expect(await preferencesOf(userId)).toEqual({})
  })
})
