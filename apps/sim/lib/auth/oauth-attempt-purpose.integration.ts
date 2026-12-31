import { db } from '@sim/db'
import { auditLog } from '@sim/db/schema'
import { emailMailerMock } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { eq } from 'drizzle-orm'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const ORIGIN = 'http://localhost:3000'
/** A refusal names no account, so this is what finds its audit entry. */
const USER_AGENT = `OAuth attempt purpose fixture ${generateId()}`

/** Sim's own auth instance mounts the check, over state saved in PostgreSQL. */
describe('OAuth attempts finishing only where they belong', () => {
  let auth: typeof import('@/lib/auth/auth').auth

  beforeAll(async () => {
    vi.stubEnv('GITHUB_CLIENT_ID', 'github-client')
    vi.stubEnv('GITHUB_CLIENT_SECRET', 'github-client-secret')
    ;({ auth } = await import('@/lib/auth/auth'))
    vi.stubGlobal('fetch', async () => {
      throw new Error('A refused callback calls no provider')
    })
  }, 90_000)

  afterAll(async () => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
    await db.delete(auditLog).where(eq(auditLog.userAgent, USER_AGENT))
  })

  it('refuses and audits a sign-in at a connected app’s callback', async () => {
    const started = await auth.handler(
      new Request(`${ORIGIN}/api/auth/sign-in/social`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN },
        body: JSON.stringify({ provider: 'github', callbackURL: '/workspace' }),
      })
    )
    expect(started.status).toBe(200)
    const { url } = (await started.json()) as { url: string }
    const callback = new URL(`${ORIGIN}/api/auth/oauth2/callback/google-drive`)
    callback.searchParams.set('code', 'authorization-code')
    callback.searchParams.set('state', new URL(url).searchParams.get('state') ?? '')
    const cookie = started.headers
      .getSetCookie()
      .map((value) => value.split(';')[0])
      .join('; ')

    const response = await auth.handler(
      new Request(callback, { headers: { cookie, 'user-agent': USER_AGENT } })
    )

    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location') ?? '')
    expect(location.pathname).toBe('/oauth-error')
    expect(location.searchParams.get('error')).toBe('state_mismatch')
    expect(response.headers.getSetCookie().join()).not.toMatch(/session_token=[^;]/)

    const audited = () => db.select().from(auditLog).where(eq(auditLog.userAgent, USER_AGENT))
    await expect.poll(async () => (await audited()).length).toBe(1)
    const [entry] = await audited()
    expect(entry).toMatchObject({
      action: 'auth.login_failed',
      actorId: null,
      metadata: { authenticationMethod: 'social', failureReason: 'provider_rejected' },
    })
  })
})
