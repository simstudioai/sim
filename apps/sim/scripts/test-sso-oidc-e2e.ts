import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { dirname } from 'node:path'
import { assertDisposableTestDatabaseUrl } from '@sim/db/testing/test-infrastructure'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { sleep } from '@sim/utils/helpers'
import { generateId, generateShortId } from '@sim/utils/id'
import { isRecordLike, toRecord } from '@sim/utils/object'
import { generateRandomHex } from '@sim/utils/random'
import { truncate } from '@sim/utils/string'
import { makeSignature } from 'better-auth/crypto'
import { exportJWK, generateKeyPair, SignJWT } from 'jose'
import postgres from 'postgres'
import { buildSsoErrorCallbackPath, readSsoErrorCode } from '@/lib/auth/sso/error-callback'

/**
 * OIDC single sign-on against a running local app (`next start`) whose `sso_provider.oidc_config`
 * is sealed at rest. The script serves its own identity provider on loopback (discovery, JWKS,
 * authorize, token) with a client secret generated for this run; its token endpoint
 * accepts a code only when the app presents that secret, so a completed sign-in proves the app
 * unsealed the stored secret. Provider settings go through the app's HTTP API; SQL seeds the
 * organization and its admin's session, and inspects what was stored. The report names each check;
 * it never holds the secret or a token.
 *
 *   SSO_OIDC_E2E_BASE_URL=http://127.0.0.1:3032 \
 *   SSO_OIDC_E2E_DATABASE_URL=postgres://…/sim_test \
 *   SSO_OIDC_E2E_AUTH_SECRET=<the app's BETTER_AUTH_SECRET> \
 *   SSO_OIDC_E2E_IDP_PORT=3033 \
 *   SSO_OIDC_E2E_REPORT_PATH=/tmp/sso-oidc-e2e-report.json \
 *   bun run test:sso-oidc:e2e
 *
 * The app needs `SSO_ENABLED=true`, a self-hosted shape (`NEXT_PUBLIC_FORCE_HOSTED=false`, so a
 * loopback IdP is a reachable configured endpoint) and the IdP's origin in `TRUSTED_ORIGINS`
 * (Better Auth's allowance for an internal IdP).
 */
const logger = createLogger('SsoOidcE2E')
const startedAt = new Date().toISOString()
const SEALED_PREFIX = /^enc:v1:/
const SESSION_COOKIE = 'better-auth.session_token'
const REDACTED = '[REDACTED]'
/**
 * Better Auth's own limiter, on under `next start`, allows three `/sign-in*` requests per client
 * within 10 seconds; each sign-in waits until the oldest of the last three is past that window.
 */
const SIGN_IN_BURST = 3
const SIGN_IN_WINDOW_MS = 11_000

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

function loopbackOrigin(name: string): URL {
  const url = new URL(requiredEnvironment(name))
  assert(new Set(['localhost', '127.0.0.1', '[::1]']).has(url.hostname), `${name}: use loopback`)
  assert.equal(url.protocol, 'http:', `${name}: use local HTTP`)
  assert.equal(url.pathname, '/', `${name}: use an origin without a path`)
  assert(!url.username && !url.password, `${name}: no credentials in the URL`)
  return url
}

const baseUrl = loopbackOrigin('SSO_OIDC_E2E_BASE_URL')
const databaseUrl = assertDisposableTestDatabaseUrl(
  requiredEnvironment('SSO_OIDC_E2E_DATABASE_URL')
)
const authSecret = requiredEnvironment('SSO_OIDC_E2E_AUTH_SECRET')
const idpPort = Number(requiredEnvironment('SSO_OIDC_E2E_IDP_PORT'))
assert(Number.isInteger(idpPort) && idpPort > 0, 'SSO_OIDC_E2E_IDP_PORT must be a port')
const reportPath = requiredEnvironment('SSO_OIDC_E2E_REPORT_PATH')

const sql = postgres(databaseUrl.toString(), { max: 2 })
const suffix = generateShortId(21, 'abcdefghijklmnopqrstuvwxyz0123456789')
const fixture = {
  orgId: generateId(),
  adminId: generateId(),
  domain: `sso-oidc-e2e-${suffix}.test`,
  providerId: `sso-oidc-e2e-${suffix}`,
  adminCookie: '',
}
const issuer = `http://127.0.0.1:${idpPort}`
const clientId = `sim-e2e-${generateShortId()}`
const clientSecret = generateRandomHex(64)
const person = {
  sub: `idp-user-${generateShortId()}`,
  email: `person@${fixture.domain}`,
  name: 'SSO E2E Person',
}

const checks: { name: string; passed: boolean; durationMs: number; detail: string }[] = []

/** Values the report and failure messages must never carry. */
const secrets = new Set<string>([clientSecret, authSecret])

function scrub(text: string): string {
  let result = text
  for (const secret of secrets) result = result.replaceAll(secret, '[redacted]')
  return truncate(result, 2000)
}

async function check(name: string, run: () => Promise<string>) {
  const started = performance.now()
  try {
    const detail = await run()
    checks.push({
      name,
      passed: true,
      durationMs: Math.round(performance.now() - started),
      detail: scrub(detail),
    })
    logger.info('Check passed', { name })
  } catch (error) {
    checks.push({
      name,
      passed: false,
      durationMs: Math.round(performance.now() - started),
      detail: scrub(getErrorMessage(error)),
    })
    throw error
  }
}

interface IssuedCode {
  redirectUri: string
  codeChallenge: string
}

/** What the identity provider saw, for assertions about the app's side of the exchange. */
const idp = {
  /** The secret the token endpoint accepts; replaced to simulate an IdP that rejects the app's. */
  acceptedSecret: clientSecret,
  codes: new Map<string, IssuedCode>(),
  tokenRequests: [] as { method: 'basic' | 'post' | 'none'; accepted: boolean }[],
  lastScope: '',
}

const { privateKey, publicKey } = await generateKeyPair('RS256', { extractable: true })
const keyId = generateShortId()
const publicJwk = { ...(await exportJWK(publicKey)), kid: keyId, alg: 'RS256', use: 'sig' }

function sendJson(response: ServerResponse, status: number, body: unknown) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' })
  response.end(JSON.stringify(body))
}

async function readBody(request: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = []
  for await (const chunk of request) chunks.push(Buffer.from(chunk))
  return Buffer.concat(chunks).toString('utf8')
}

function pkceChallenge(verifier: string): string {
  return createHash('sha256').update(verifier).digest('base64url')
}

async function handleToken(request: IncomingMessage, response: ServerResponse) {
  const form = new URLSearchParams(await readBody(request))
  const authorization = request.headers.authorization ?? ''
  let method: 'basic' | 'post' | 'none' = 'none'
  let presentedId: string | null = null
  let presentedSecret: string | null = null
  if (authorization.startsWith('Basic ')) {
    method = 'basic'
    const decoded = Buffer.from(authorization.slice(6), 'base64').toString('utf8')
    const separator = decoded.indexOf(':')
    presentedId = decodeURIComponent(decoded.slice(0, separator))
    presentedSecret = decodeURIComponent(decoded.slice(separator + 1))
  } else if (form.has('client_secret')) {
    method = 'post'
    presentedId = form.get('client_id')
    presentedSecret = form.get('client_secret')
  }
  const accepted = presentedId === clientId && presentedSecret === idp.acceptedSecret
  idp.tokenRequests.push({ method, accepted })
  if (!accepted) {
    sendJson(response, 401, { error: 'invalid_client' })
    return
  }
  const code = form.get('code') ?? ''
  const issued = idp.codes.get(code)
  idp.codes.delete(code)
  if (
    form.get('grant_type') !== 'authorization_code' ||
    !issued ||
    form.get('redirect_uri') !== issued.redirectUri ||
    pkceChallenge(form.get('code_verifier') ?? '') !== issued.codeChallenge
  ) {
    sendJson(response, 400, { error: 'invalid_grant' })
    return
  }
  const accessToken = generateRandomHex(48)
  const now = Math.floor(Date.now() / 1000)
  const idToken = await new SignJWT({ email: person.email, name: person.name })
    .setProtectedHeader({ alg: 'RS256', kid: keyId })
    .setIssuer(issuer)
    .setAudience(clientId)
    .setSubject(person.sub)
    .setIssuedAt(now)
    .setExpirationTime(now + 300)
    .sign(privateKey)
  secrets.add(accessToken)
  secrets.add(idToken)
  sendJson(response, 200, {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: 300,
    id_token: idToken,
    scope: 'openid profile email',
  })
}

function handleAuthorize(url: URL, response: ServerResponse) {
  const params = url.searchParams
  const redirectUri = params.get('redirect_uri') ?? ''
  const state = params.get('state') ?? ''
  const codeChallenge = params.get('code_challenge') ?? ''
  if (
    params.get('client_id') !== clientId ||
    params.get('response_type') !== 'code' ||
    !(params.get('scope') ?? '').split(' ').includes('openid') ||
    params.get('code_challenge_method') !== 'S256' ||
    !codeChallenge ||
    !state ||
    !redirectUri.startsWith(`${baseUrl.origin}/api/auth/sso/callback/`)
  ) {
    sendJson(response, 400, { error: 'invalid_request' })
    return
  }
  idp.lastScope = params.get('scope') ?? ''
  const code = generateRandomHex(32)
  idp.codes.set(code, { redirectUri, codeChallenge })
  const target = new URL(redirectUri)
  target.searchParams.set('code', code)
  target.searchParams.set('state', state)
  response.writeHead(302, { location: target.toString() })
  response.end()
}

const idpServer = createServer((request, response) => {
  const url = new URL(request.url ?? '/', issuer)
  const route = `${request.method} ${url.pathname}`
  void (async () => {
    switch (route) {
      case 'GET /.well-known/openid-configuration':
        return sendJson(response, 200, {
          issuer,
          authorization_endpoint: `${issuer}/authorize`,
          token_endpoint: `${issuer}/token`,
          jwks_uri: `${issuer}/jwks`,
          response_types_supported: ['code'],
          subject_types_supported: ['public'],
          id_token_signing_alg_values_supported: ['RS256'],
          token_endpoint_auth_methods_supported: ['client_secret_basic', 'client_secret_post'],
          code_challenge_methods_supported: ['S256'],
        })
      case 'GET /jwks':
        return sendJson(response, 200, { keys: [publicJwk] })
      case 'GET /authorize':
        return handleAuthorize(url, response)
      case 'POST /token':
        return handleToken(request, response)
      default:
        return sendJson(response, 404, { error: 'not_found' })
    }
  })().catch((error: unknown) => {
    logger.error('Identity provider request failed', {
      route,
      error: scrub(getErrorMessage(error)),
    })
    if (!response.headersSent) sendJson(response, 500, { error: 'server_error' })
  })
})

/** Cookies the app set, as a browser would hold them for its origin. */
class CookieJar {
  private readonly cookies = new Map<string, string>()

  absorb(response: Response) {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(';')
      const separator = pair.indexOf('=')
      const name = pair.slice(0, separator).trim()
      const value = pair.slice(separator + 1).trim()
      const expired = attributes.some((attribute) => /^\s*max-age=0\s*$/i.test(attribute))
      if (!value || expired) this.cookies.delete(name)
      else this.cookies.set(name, value)
    }
  }

  has(name: string): boolean {
    return this.cookies.has(name)
  }

  header(): string {
    return [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; ')
  }
}

interface AppRequest {
  method?: string
  body?: unknown
  cookie?: string
  jar?: CookieJar
}

async function app(path: string, options: AppRequest = {}) {
  const headers = new Headers({ origin: baseUrl.origin })
  const cookie = options.cookie ?? options.jar?.header()
  if (cookie) headers.set('cookie', cookie)
  if (options.body !== undefined) headers.set('content-type', 'application/json')
  // boundary-raw-fetch: the E2E drives a separately running local app over real HTTP, redirects by hand
  const response = await fetch(new URL(path, baseUrl), {
    method: options.method ?? 'GET',
    headers,
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    redirect: 'manual',
    signal: AbortSignal.timeout(120_000),
  })
  options.jar?.absorb(response)
  const text = await response.text()
  return { status: response.status, headers: response.headers, text }
}

function json(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text)
  assert(isRecordLike(parsed), 'Expected a JSON object')
  return parsed
}

const signInTimes: number[] = []

async function waitForSignInWindow() {
  if (signInTimes.length >= SIGN_IN_BURST) {
    const oldest = signInTimes[signInTimes.length - SIGN_IN_BURST]
    const wait = oldest + SIGN_IN_WINDOW_MS - Date.now()
    if (wait > 0) await sleep(wait)
  }
  signInTimes.push(Date.now())
}

const callbackUrl = new URL('/workspace', baseUrl).toString()
const errorCallbackUrl = new URL(
  buildSsoErrorCallbackPath({ callbackUrl: '/workspace', providerId: fixture.providerId }),
  baseUrl
).toString()

interface SignInResult {
  jar: CookieJar
  callbackStatus: number
  location: string
  callbackBody: string
}

/** A person's SP-initiated sign-in: the app's start, the IdP's approval, the app's callback. */
async function signIn(): Promise<SignInResult> {
  const jar = new CookieJar()
  await waitForSignInWindow()
  const start = await app('/api/auth/sign-in/sso', {
    method: 'POST',
    jar,
    body: {
      providerId: fixture.providerId,
      callbackURL: callbackUrl,
      errorCallbackURL: errorCallbackUrl,
    },
  })
  assert.equal(start.status, 200, `sign-in/sso: ${start.status} ${start.text}`)
  const authorizeUrl = new URL(String(json(start.text).url))
  assert.equal(authorizeUrl.origin, issuer, 'The app sends the browser to the IdP')

  const approval = await fetch(authorizeUrl, {
    redirect: 'manual',
    signal: AbortSignal.timeout(30_000),
  })
  assert.equal(approval.status, 302, `IdP authorize: ${approval.status} ${await approval.text()}`)
  const callback = new URL(approval.headers.get('location') ?? '')
  assert.equal(callback.origin, baseUrl.origin, 'The IdP returns the browser to the app')

  const result = await app(`${callback.pathname}${callback.search}`, { jar })
  return {
    jar,
    callbackStatus: result.status,
    location: result.headers.get('location') ?? '',
    callbackBody: result.text,
  }
}

async function sessionOf(jar: CookieJar) {
  const response = await app('/api/auth/get-session', { jar })
  assert.equal(response.status, 200, `get-session: ${response.status}`)
  if (response.text === 'null' || !response.text) return null
  const body = json(response.text)
  return { user: toRecord(body.user), session: toRecord(body.session) }
}

async function storedOidcConfig(): Promise<string> {
  const rows = await sql<{ oidcConfig: string | null }[]>`
    select oidc_config as "oidcConfig" from sso_provider where provider_id = ${fixture.providerId}`
  assert.equal(rows.length, 1, 'Exactly one provider row')
  const stored = rows[0].oidcConfig
  assert(stored, 'oidc_config is stored')
  return stored
}

function assertSealed(value: string, label: string) {
  assert.match(value, SEALED_PREFIX, `${label} is sealed`)
  for (const secret of secrets)
    assert(!value.includes(secret), `${label} holds no plaintext secret`)
}

async function assertSignedInAsPerson(result: SignInResult) {
  assert.equal(result.callbackStatus, 302, `callback: ${result.callbackStatus}`)
  assert.equal(result.location, callbackUrl, `callback redirect: ${result.location}`)
  assert(result.jar.has(SESSION_COOKIE), 'The callback sets a session cookie')
  const current = await sessionOf(result.jar)
  assert(current, 'The session cookie names a live session')
  assert.equal(current.user.email, person.email, 'The session belongs to the IdP user')
  assert.equal(current.session.activeOrganizationId, fixture.orgId, 'SSO admitted the org')
  return String(current.user.id)
}

function lastTokenRequest() {
  const last = idp.tokenRequests.at(-1)
  assert(last, 'The app called the token endpoint')
  return last
}

function registration(overrides: Record<string, unknown>) {
  return app('/api/auth/sso/register', {
    method: 'POST',
    cookie: fixture.adminCookie,
    body: {
      orgId: fixture.orgId,
      providerType: 'oidc',
      providerId: fixture.providerId,
      issuer,
      domain: fixture.domain,
      clientId,
      clientSecret,
      authorizationEndpoint: `${issuer}/authorize`,
      tokenEndpoint: `${issuer}/token`,
      jwksEndpoint: `${issuer}/jwks`,
      ...overrides,
    },
  })
}

async function seed() {
  const adminEmail = `admin@${fixture.domain}`
  const sessionToken = generateShortId()
  await sql.begin(async (tx) => {
    await tx`insert into "user" (id, name, email, normalized_email, email_verified, created_at, updated_at)
      values (${fixture.adminId}, 'SSO E2E Admin', ${adminEmail}, ${adminEmail}, true, now(), now())`
    await tx`insert into user_stats (id, user_id) values (${generateId()}, ${fixture.adminId})`
    await tx`insert into organization (id, name, slug, created_at)
      values (${fixture.orgId}, 'SSO E2E', ${`sso-oidc-e2e-${suffix}`}, now())`
    await tx`insert into member (id, user_id, organization_id, role)
      values (${generateId()}, ${fixture.adminId}, ${fixture.orgId}, 'owner')`
    await tx`insert into session (id, token, user_id, active_organization_id, expires_at, created_at, updated_at)
      values (${generateId()}, ${sessionToken}, ${fixture.adminId}, ${fixture.orgId}, now() + interval '1 day', now(), now())`
    await tx`insert into sso_domain (id, organization_id, domain, status, verification_token, verified_at, created_by)
      values (${generateId()}, ${fixture.orgId}, ${fixture.domain}, 'verified', ${generateShortId()}, now(), ${fixture.adminId})`
  })
  const signed = `${sessionToken}.${await makeSignature(sessionToken, authSecret)}`
  fixture.adminCookie = `${SESSION_COOKIE}=${encodeURIComponent(signed)}`
}

async function cleanup() {
  await sql.begin(async (tx) => {
    await tx`delete from sso_provider where provider_id = ${fixture.providerId}`
    await tx`delete from organization where id = ${fixture.orgId}`
    await tx`delete from "user" where email like ${`%@${fixture.domain}`}`
  })
}

let firstUserId = ''
let sealedBeforeUpdate = ''

async function run() {
  await new Promise<void>((resolve, reject) => {
    idpServer.once('error', reject)
    idpServer.listen(idpPort, '127.0.0.1', resolve)
  })
  await check('seed an organization with a verified domain and an admin session', async () => {
    await seed()
    return `organization with domain ${fixture.domain}`
  })

  await check('register an OIDC provider through the app', async () => {
    const response = await registration({ skipUserInfoEndpoint: true })
    assert.equal(response.status, 200, `register: ${response.status} ${response.text}`)
    assert(!response.text.includes(clientSecret), 'The response does not echo the secret')
    return `POST /api/auth/sso/register -> ${response.status}`
  })

  await check('oidc_config is sealed at rest', async () => {
    const stored = await storedOidcConfig()
    assertSealed(stored, 'oidc_config')
    assert(!stored.includes(clientId), 'The client ID is inside the sealed value too')
    sealedBeforeUpdate = stored
    return `stored value starts with enc:v1: (${stored.length} chars), no secret or client ID in it`
  })

  await check('the provider list redacts the secret and shows its hint', async () => {
    const response = await app(
      `/api/auth/sso/providers?organizationId=${encodeURIComponent(fixture.orgId)}`,
      { cookie: fixture.adminCookie }
    )
    assert.equal(response.status, 200, `providers: ${response.status}`)
    assert(!response.text.includes(clientSecret), 'The list does not carry the secret')
    const providers = json(response.text).providers
    assert(Array.isArray(providers), 'Expected a provider list')
    const provider = providers.map(toRecord).find((p) => p.providerId === fixture.providerId)
    assert(provider, 'The registered provider is listed')
    const config = json(String(provider.oidcConfig))
    assert.equal(config.clientSecret, REDACTED, 'The secret is redacted')
    assert.equal(config.clientSecretHint, clientSecret.slice(-4), 'The hint is read unsealed')
    assert.equal(config.clientId, clientId, 'The client ID is read unsealed')
    return 'clientSecret redacted; hint and client ID match what was registered'
  })

  await check('a first SSO sign-in exchanges the code with the stored secret', async () => {
    const result = await signIn()
    const token = lastTokenRequest()
    assert(token.accepted, `The IdP accepted the app's client secret (${token.method})`)
    firstUserId = await assertSignedInAsPerson(result)
    return `token endpoint accepted the secret via client_secret_${token.method}; session for the IdP user in the organization`
  })

  await check('the linked account stores its tokens sealed', async () => {
    const rows = await sql<
      { accessToken: string | null; idToken: string | null; accountId: string }[]
    >`select access_token as "accessToken", id_token as "idToken", account_id as "accountId"
      from account where provider_id = ${fixture.providerId} and user_id = ${firstUserId}`
    assert.equal(rows.length, 1, 'One account links the user to the provider')
    const [row] = rows
    assert.equal(row.accountId, person.sub, 'The account is the IdP subject')
    assert(row.accessToken, 'The access token is stored')
    assert(row.idToken, 'The ID token is stored')
    assertSealed(row.accessToken, 'account.access_token')
    assertSealed(row.idToken, 'account.id_token')
    return 'access_token and id_token start with enc:v1: and hold no issued token'
  })

  await check('a second sign-in reuses the same user and account', async () => {
    const before = idp.tokenRequests.length
    const result = await signIn()
    assert.equal(idp.tokenRequests.length, before + 1, 'One more code exchange')
    assert(lastTokenRequest().accepted, 'The IdP accepted the secret again')
    const userId = await assertSignedInAsPerson(result)
    assert.equal(userId, firstUserId, 'Same user as the first sign-in')
    const [users] = await sql<{ count: number }[]>`
      select count(*)::int as count from "user" where email = ${person.email}`
    const [accounts] = await sql<{ count: number }[]>`
      select count(*)::int as count from account where provider_id = ${fixture.providerId}`
    assert.equal(users.count, 1, 'No duplicate user')
    assert.equal(accounts.count, 1, 'No duplicate account')
    return 'same user id, one user row, one account row'
  })

  await check('changing an identity field while accounts are linked is refused', async () => {
    const response = await registration({
      clientSecret: REDACTED,
      skipUserInfoEndpoint: true,
      tokenEndpoint: `${issuer}/token?moved=1`,
    })
    assert.equal(response.status, 409, `identity change: ${response.status} ${response.text}`)
    assert(!response.text.includes(clientSecret), 'The refusal does not echo the secret')
    assert.equal(await storedOidcConfig(), sealedBeforeUpdate, 'The stored value is untouched')
    return '409 for a new token endpoint; sealed column unchanged'
  })

  await check('updating a non-identity setting keeps the secret sealed and working', async () => {
    const response = await registration({
      clientSecret: REDACTED,
      skipUserInfoEndpoint: true,
      scopes: ['openid', 'email'],
    })
    assert.equal(response.status, 200, `update: ${response.status} ${response.text}`)
    const stored = await storedOidcConfig()
    assertSealed(stored, 'oidc_config after update')
    assert.notEqual(stored, sealedBeforeUpdate, 'The update rewrote the sealed value')
    return 'kept-secret ([REDACTED]) scope update -> 200; column re-sealed with a new value'
  })

  await check('sign-in after the update uses the new scopes and the kept secret', async () => {
    const result = await signIn()
    assert.equal(idp.lastScope, 'openid email', `authorize scope: ${idp.lastScope}`)
    assert(lastTokenRequest().accepted, 'The IdP accepted the kept secret')
    const userId = await assertSignedInAsPerson(result)
    assert.equal(userId, firstUserId, 'Same user as before the update')
    return 'authorize carried the updated scopes; token exchange accepted; same user'
  })

  await check('an IdP that rejects the secret fails the sign-in cleanly', async () => {
    idp.acceptedSecret = generateRandomHex(64)
    secrets.add(idp.acceptedSecret)
    try {
      const result = await signIn()
      const token = lastTokenRequest()
      assert(!token.accepted, 'The IdP rejected the exchange')
      assert.equal(result.callbackStatus, 302, `callback: ${result.callbackStatus}`)
      assert(result.location.startsWith(errorCallbackUrl), 'The redirect is the SSO error page')
      const code = readSsoErrorCode(new URL(result.location).searchParams)
      assert(code && code !== 'sso_failed', `The plugin names its error: ${code}`)
      for (const text of [result.location, result.callbackBody])
        for (const secret of secrets) assert(!text.includes(secret), 'No secret in the response')
      assert(!result.jar.has(SESSION_COOKIE), 'No session cookie')
      assert.equal(await sessionOf(result.jar), null, 'No session')
      return `302 to the SSO error page with error=${code}; no session`
    } finally {
      idp.acceptedSecret = clientSecret
    }
  })
}

try {
  await run()
} catch (error) {
  logger.error('SSO OIDC e2e failed', { error: scrub(getErrorMessage(error)) })
  process.exitCode = 1
} finally {
  idpServer.close()
  try {
    await check('remove the disposable organization, provider and users', async () => {
      await cleanup()
      return 'deleted'
    })
  } catch (error) {
    logger.error('SSO OIDC e2e cleanup failed', { error: scrub(getErrorMessage(error)) })
    process.exitCode = 1
  } finally {
    await sql.end()
    await mkdir(dirname(reportPath), { recursive: true })
    await writeFile(
      reportPath,
      `${JSON.stringify(
        {
          startedAt,
          finishedAt: new Date().toISOString(),
          status: process.exitCode ? 'failed' : 'passed',
          transport: 'HTTP against a local Next.js app and PostgreSQL, with an in-process OIDC IdP',
          checks,
          tokenRequests: idp.tokenRequests,
        },
        null,
        2
      )}\n`
    )
  }
}
