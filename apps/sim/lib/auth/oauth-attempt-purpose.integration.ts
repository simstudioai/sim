import { emailMailerMock } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

const ORIGIN = 'http://localhost:3000'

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

  afterAll(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })

  it('refuses a sign-in at a connected app’s callback', async () => {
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

    const response = await auth.handler(new Request(callback, { headers: { cookie } }))

    expect(response.status).toBe(302)
    const location = new URL(response.headers.get('location') ?? '')
    expect(location.pathname).toBe('/oauth-error')
    expect(location.searchParams.get('error')).toBe('state_mismatch')
    expect(response.headers.getSetCookie().join()).not.toMatch(/session_token=[^;]/)
  })
})
