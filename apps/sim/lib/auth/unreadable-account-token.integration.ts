/**
 * One stored OAuth token that does not open (sealed under another key) must cost its owner only
 * that connection, never the sign-in, the lists, or the way to fix it. Runs Better Auth's real
 * handler and Sim's own account queries against real PostgreSQL.
 */
import { db } from '@sim/db'
import { account, credential, pendingCredentialDraft, user, workspace } from '@sim/db/schema'
import { deleteWorkspaceFixture, insertWorkspaceFixture } from '@sim/db/testing/workspace-fixtures'
import { seal } from '@sim/security/encryption'
import { jsonResponse } from '@sim/testing/helpers/http'
import { emailMailerMock } from '@sim/testing/mocks/email-mailer.mock'
import { emailTemplatesMock } from '@sim/testing/mocks/email-templates.mock'
import { posthogServerMock } from '@sim/testing/mocks/posthog-server.mock'
import { generateId } from '@sim/utils/id'
import { hashPassword } from 'better-auth/crypto'
import { eq, sql } from 'drizzle-orm'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => {
  process.env.GOOGLE_CLIENT_ID = 'unreadable-token-integration-client'
  process.env.GOOGLE_CLIENT_SECRET = 'unreadable-token-integration-secret'
  process.env.SLACK_CLIENT_ID = 'unreadable-token-integration-slack-client'
  process.env.SLACK_CLIENT_SECRET = 'unreadable-token-integration-slack-secret'
})

vi.mock('@/lib/messaging/email/mailer', () => emailMailerMock)
vi.mock('@/components/emails', () => emailTemplatesMock)
vi.mock('@/lib/posthog/server', () => posthogServerMock)

import { toWorkspaceCredential } from '@/lib/credentials/application/presentation'
import {
  disconnectOAuthAccounts,
  listOAuthConnectionsForUser,
} from '@/lib/credentials/oauth-accounts'
import { listVisibleWorkspaceCredentials } from '@/lib/credentials/queries'
import { getCredential } from '@/lib/oauth/credential-service'
import { completeOAuthCredentialToken } from '@/lib/oauth/token-resolution'

const ORIGIN = 'http://localhost:3000'
const DISCOVERY_URL = 'https://accounts.google.com/.well-known/openid-configuration'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const USERINFO_URL = 'https://openidconnect.googleapis.com/v1/userinfo'
const SLACK_TOKEN_URL = 'https://slack.com/api/oauth.v2.access'
const SLACK_TEAM_ID = 'TUNREADABLE1'
const PASSWORD = 'Unreadable-token-fixture-password-52!'
const OTHER_KEY_HEX = 'e'.repeat(64)
const HOUR_MS = 60 * 60 * 1000

const userId = generateId()
const email = `${userId}@unreadable-token.test`
const workspaceId = generateId()
const subject = `subject-${generateId()}`
const broken = { accountId: generateId(), credentialId: generateId() }
const healthy = { accountId: generateId(), credentialId: generateId() }
const originalFetch = globalThis.fetch

/** Whether the fixture Slack endpoint refuses the next refresh as revoked. */
let slackRevokes = false

/** A token sealed under a key this deployment does not hold. */
const unreadable = (column: 'access_token' | 'refresh_token' | 'id_token', value = 'lost') =>
  seal(value, Buffer.from(OTHER_KEY_HEX, 'hex'), `account.${column}`)

function idToken() {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url')
  const claims = { sub: subject, email, email_verified: true, name: 'Unreadable token fixture' }
  return `${part({ alg: 'none' })}.${part(claims)}.signature`
}

function cookieHeader(response: Response, previous = '') {
  const cookies = new Map<string, string>()
  for (const value of [...previous.split('; '), ...response.headers.getSetCookie()]) {
    const pair = value.split(';')[0]
    const separator = pair.indexOf('=')
    if (separator > 0) cookies.set(pair.slice(0, separator), pair.slice(separator + 1))
  }
  return [...cookies].map(([name, value]) => `${name}=${value}`).join('; ')
}

/** The whole account row as stored, ciphertext included. */
async function storedRow(accountId: string) {
  const [row] = await db.execute<{ stored: Record<string, unknown> }>(
    sql`SELECT to_jsonb(account) AS stored FROM account WHERE id = ${accountId}`
  )
  return row?.stored
}

async function run(credentialId: string) {
  const stored = await getCredential('unreadable-token', credentialId, userId)
  if (!stored) throw new Error('Missing fixture credential')
  return completeOAuthCredentialToken({
    requestId: 'unreadable-token',
    credential: stored,
    resolvedCredentialId: stored.resolvedCredentialId,
    workspaceId,
  })
}

async function credentialsNeedingReconnect() {
  const { data } = await listVisibleWorkspaceCredentials({
    workspaceId,
    userId,
    workspaceAccess: { canAdmin: true },
  })
  return data.flatMap((row) => (toWorkspaceCredential(row).needsReconnect ? [row.id] : []))
}

describe('a user with one stored account token that does not open', () => {
  let auth: typeof import('@/lib/auth/auth').auth

  const post = (path: string, body: object, cookie = '') =>
    auth.handler(
      new Request(`${ORIGIN}/api/auth/${path}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: ORIGIN, cookie },
        body: JSON.stringify(body),
      })
    )
  const signIn = (password = PASSWORD) => post('sign-in/email', { email, password })

  /** Sends the provider's answer for the flow `started` began back to its callback. */
  async function finishAtProvider(started: Response, callbackPath: string, cookie = '') {
    expect(started.status).toBe(200)
    const { url } = (await started.json()) as { url: string }
    const state = new URL(url).searchParams.get('state')
    if (!state) throw new Error('The OAuth flow did not return a state')
    return auth.handler(
      new Request(
        `${ORIGIN}/api/auth/${callbackPath}?code=fixture-code&state=${encodeURIComponent(state)}`,
        { headers: { cookie: cookieHeader(started, cookie) } }
      )
    )
  }

  beforeAll(async () => {
    ;({ auth } = await import('@/lib/auth/auth'))
    const now = new Date()
    await db.insert(user).values({
      id: userId,
      name: 'Unreadable token fixture',
      email,
      emailVerified: true,
      createdAt: now,
      updatedAt: now,
    })
    await insertWorkspaceFixture(db, {
      id: workspaceId,
      name: 'Unreadable token fixture',
      ownerId: userId,
      billedAccountUserId: userId,
    })
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      const target = typeof input === 'string' || input instanceof URL ? String(input) : input.url
      if (target === DISCOVERY_URL) {
        return jsonResponse({
          issuer: 'https://accounts.google.com',
          authorization_endpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
          token_endpoint: TOKEN_URL,
          userinfo_endpoint: USERINFO_URL,
        })
      }
      /** Like Google on a repeat consent, the answer carries no new refresh token. */
      if (target === TOKEN_URL) {
        return jsonResponse({
          access_token: 'fresh-access',
          id_token: idToken(),
          expires_in: 3600,
          token_type: 'Bearer',
        })
      }
      if (target === SLACK_TOKEN_URL) {
        return jsonResponse(
          slackRevokes
            ? { ok: false, error: 'invalid_refresh_token' }
            : {
                ok: true,
                access_token: 'fresh-slack-access',
                refresh_token: 'fresh-slack-refresh',
                expires_in: 3600,
              }
        )
      }
      if (target === USERINFO_URL) {
        return jsonResponse({ sub: subject, email, name: 'Unreadable token fixture' })
      }
      throw new Error('Unexpected provider target')
    })
  }, 90_000)

  beforeEach(async () => {
    slackRevokes = false
    await db.delete(credential).where(eq(credential.workspaceId, workspaceId))
    await db.delete(account).where(eq(account.userId, userId))
    const past = new Date(Date.now() - 60_000)
    const row = { userId, createdAt: past, updatedAt: past }
    await db.insert(account).values({
      ...row,
      id: generateId(),
      accountId: userId,
      providerId: 'credential',
      password: await hashPassword(PASSWORD),
    })
    await db.insert(account).values({
      ...row,
      id: broken.accountId,
      accountId: `${subject}-${generateId()}`,
      providerId: 'google-drive',
      accessToken: unreadable('access_token'),
      refreshToken: unreadable('refresh_token'),
      idToken: unreadable('id_token'),
      accessTokenExpiresAt: new Date(Date.now() + HOUR_MS),
    })
    await db.insert(account).values({
      ...row,
      id: healthy.accountId,
      accountId: `other-${generateId()}`,
      providerId: 'google-email',
      accessToken: 'healthy-access',
      refreshToken: 'healthy-refresh',
      idToken: idToken(),
      accessTokenExpiresAt: new Date(Date.now() + HOUR_MS),
    })
    await db.insert(credential).values([
      {
        id: broken.credentialId,
        type: 'oauth',
        workspaceId,
        accountId: broken.accountId,
        providerId: 'google-drive',
        displayName: 'Broken',
        createdBy: userId,
      },
      {
        id: healthy.credentialId,
        type: 'oauth',
        workspaceId,
        accountId: healthy.accountId,
        providerId: 'google-email',
        displayName: 'Healthy',
        createdBy: userId,
      },
    ])
  })

  afterEach(() => vi.unstubAllEnvs())

  afterAll(async () => {
    globalThis.fetch = originalFetch
    vi.unstubAllGlobals()
    await deleteWorkspaceFixture(db, eq(workspace.id, workspaceId))
    await db.delete(user).where(eq(user.id, userId))
  })

  it('signs in with the right password only, leaving the stored row as it was', async () => {
    const before = await storedRow(broken.accountId)

    expect((await signIn('not-the-password')).status).toBe(401)
    const signedIn = await signIn()
    expect(signedIn.status).toBe(200)

    const accounts = await auth.handler(
      new Request(`${ORIGIN}/api/auth/list-accounts`, {
        headers: { cookie: cookieHeader(signedIn) },
      })
    )
    expect(accounts.status).toBe(200)
    expect(await accounts.json()).toHaveLength(3)
    expect(await storedRow(broken.accountId)).toEqual(before)
  })

  it('signs in through a provider whose own row holds the unreadable refresh token', async () => {
    const accountId = generateId()
    await db.insert(account).values({
      id: accountId,
      userId,
      accountId: subject,
      providerId: 'google',
      accessToken: unreadable('access_token'),
      refreshToken: unreadable('refresh_token'),
      createdAt: new Date(),
      updatedAt: new Date(),
    })
    const before = await storedRow(accountId)

    const started = await post('sign-in/social', { provider: 'google', callbackURL: '/workspace' })
    const callback = await finishAtProvider(started, 'callback/google')

    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).toContain('/workspace')
    expect(cookieHeader(callback)).toContain('session_token')
    const [updated] = await db
      .select({ accessToken: account.accessToken })
      .from(account)
      .where(eq(account.id, accountId))
    expect(updated.accessToken).toBe('fresh-access')
    expect((await storedRow(accountId))?.refresh_token).toBe(before?.refresh_token)
  })

  it('lists every connection', async () => {
    const connections = await listOAuthConnectionsForUser(userId)

    expect(connections.flatMap((connection) => connection.accounts.map(({ id }) => id))).toEqual(
      expect.arrayContaining([broken.accountId, healthy.accountId])
    )
  })

  it('asks to reconnect only the affected credential, and stops once the key is back', async () => {
    const before = await storedRow(broken.accountId)

    expect(await credentialsNeedingReconnect()).toEqual([broken.credentialId])
    await expect(run(broken.credentialId)).resolves.toEqual({
      ok: false,
      status: 401,
      code: 'OAUTH_CREDENTIAL_REVOKED',
      error: 'The saved google-drive connection can no longer be read. Reconnect it to continue.',
    })
    await expect(run(healthy.credentialId)).resolves.toMatchObject({
      ok: true,
      token: { accessToken: 'healthy-access' },
    })
    expect(await storedRow(broken.accountId)).toEqual(before)

    vi.stubEnv('ENCRYPTION_KEY', OTHER_KEY_HEX)
    expect(await credentialsNeedingReconnect()).toEqual([healthy.credentialId])
    await expect(run(broken.credentialId)).resolves.toMatchObject({
      ok: true,
      token: { accessToken: 'lost' },
    })
  })

  it('keeps using a readable access token until it expires without a readable refresh token', async () => {
    await db
      .update(account)
      .set({ accessToken: 'still-valid-access' })
      .where(eq(account.id, broken.accountId))
    expect(await credentialsNeedingReconnect()).toEqual([])
    await expect(run(broken.credentialId)).resolves.toMatchObject({
      ok: true,
      token: { accessToken: 'still-valid-access' },
    })

    await db
      .update(account)
      .set({ accessTokenExpiresAt: new Date(Date.now() - 1000) })
      .where(eq(account.id, broken.accountId))
    expect(await credentialsNeedingReconnect()).toEqual([broken.credentialId])
    await expect(run(broken.credentialId)).resolves.toMatchObject({
      ok: false,
      code: 'OAUTH_CREDENTIAL_REVOKED',
    })
  })

  it('replaces an unreadable access token through a readable refresh token', async () => {
    await db
      .update(account)
      .set({ refreshToken: 'readable-refresh' })
      .where(eq(account.id, broken.accountId))

    expect(await credentialsNeedingReconnect()).toEqual([])
    await expect(run(broken.credentialId)).resolves.toMatchObject({
      ok: true,
      token: { accessToken: 'fresh-access' },
    })
  })

  it('reads the Shopify shop domain from its other copy when the id token does not open', async () => {
    const shopDomain = 'unreadable-fixture.myshopify.com'
    await db
      .update(account)
      .set({ providerId: 'shopify', accessToken: 'shop-access', tenantDomain: shopDomain })
      .where(eq(account.id, broken.accountId))

    await expect(run(broken.credentialId)).resolves.toMatchObject({
      ok: true,
      token: { accessToken: 'shop-access', idToken: shopDomain },
    })
  })

  /**
   * Puts both accounts in one Slack installation with expired tokens, the broken one expiring last
   * so the installation's refresh considers it first.
   */
  async function moveBothToOneSlackTeam(tokens: { brokenRefresh: string }) {
    const expired = { providerId: 'slack', refreshToken: 'shared-slack-refresh' }
    await db
      .update(account)
      .set({
        ...expired,
        accountId: `${SLACK_TEAM_ID}-usr_U1-${generateId()}`,
        refreshToken: tokens.brokenRefresh,
        accessTokenExpiresAt: new Date(Date.now() - 1000),
      })
      .where(eq(account.id, broken.accountId))
    await db
      .update(account)
      .set({
        ...expired,
        accountId: `${SLACK_TEAM_ID}-usr_U2-${generateId()}`,
        accessTokenExpiresAt: new Date(Date.now() - 60_000),
      })
      .where(eq(account.id, healthy.accountId))
  }

  it('refreshes a Slack account whose access token does not open', async () => {
    await moveBothToOneSlackTeam({ brokenRefresh: 'shared-slack-refresh' })

    expect(await credentialsNeedingReconnect()).toEqual([])
    await expect(run(broken.credentialId)).resolves.toMatchObject({
      ok: true,
      token: { accessToken: 'fresh-slack-access' },
    })
  })

  it('refreshes a Slack account past a teammate row that does not open', async () => {
    await moveBothToOneSlackTeam({ brokenRefresh: unreadable('refresh_token') })

    await expect(run(healthy.credentialId)).resolves.toMatchObject({
      ok: true,
      token: { accessToken: 'fresh-slack-access' },
    })
  })

  it('records a Slack revocation past a teammate row that does not open', async () => {
    slackRevokes = true
    await moveBothToOneSlackTeam({ brokenRefresh: unreadable('refresh_token') })
    const before = await storedRow(broken.accountId)

    await expect(run(healthy.credentialId)).resolves.toMatchObject({
      ok: false,
      code: 'OAUTH_CREDENTIAL_REVOKED',
    })
    expect((await storedRow(healthy.accountId))?.refresh_revoked_code).toBe('invalid_refresh_token')
    expect(await storedRow(broken.accountId)).toEqual(before)
  })

  it('disconnects either account without touching the other', async () => {
    const before = await storedRow(broken.accountId)
    await disconnectOAuthAccounts({ userId, provider: 'google', accountId: healthy.accountId })
    expect(await storedRow(healthy.accountId)).toBeUndefined()
    expect(await storedRow(broken.accountId)).toEqual(before)

    await disconnectOAuthAccounts({ userId, provider: 'google', accountId: broken.accountId })
    expect(await storedRow(broken.accountId)).toBeUndefined()
  })

  it('disconnects a QuickBooks account whose tokens cannot be sent for revocation', async () => {
    await db
      .update(account)
      .set({ providerId: 'quickbooks' })
      .where(eq(account.id, broken.accountId))

    await disconnectOAuthAccounts({ userId, provider: 'quickbooks', accountId: broken.accountId })

    expect(await storedRow(broken.accountId)).toBeUndefined()
  })

  it('reconnects the affected credential', async () => {
    const cookie = cookieHeader(await signIn())
    const draftId = generateId()
    await db.insert(pendingCredentialDraft).values({
      id: draftId,
      userId,
      workspaceId,
      providerId: 'google-drive',
      displayName: 'Broken',
      credentialId: broken.credentialId,
      expiresAt: new Date(Date.now() + 10 * 60_000),
    })
    const callbackURL = `${ORIGIN}/workspace/${workspaceId}/integrations?credentialDraftId=${draftId}`
    const started = await post('oauth2/link', { providerId: 'google-drive', callbackURL }, cookie)
    const callback = await finishAtProvider(started, 'oauth2/callback/google-drive', cookie)

    expect(callback.status).toBe(302)
    expect(callback.headers.get('location')).not.toContain('error')
    expect(await credentialsNeedingReconnect()).toEqual([])
    await expect(run(broken.credentialId)).resolves.toMatchObject({
      ok: true,
      token: { accessToken: 'fresh-access' },
    })
  })
})
