import { resetEnvFlagsMock, setEnvFlags } from '@sim/testing'
import { resetEnvMock, setEnv } from '@sim/testing/mocks/env.mock'
import { unstable_doesMiddlewareMatch } from 'next/experimental/testing/server'
import { NextRequest } from 'next/server'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { deploymentAuthCookieName } from '@/lib/core/security/deployment'
import { config, proxy, resolveApiCorsPolicy } from '@/proxy'

setEnv({
  NEXT_PUBLIC_APP_URL: 'https://app.sim.test',
  SIM_MCP_URL: 'https://mcp.sim.test/mcp',
})
afterAll(resetEnvMock)

describe('browser extension frame boundary', () => {
  afterEach(() => setEnv({ BROWSER_EXTENSION_IDS: undefined }))

  it('allows only configured extension ancestors on the dedicated surface', async () => {
    setEnv({ BROWSER_EXTENSION_IDS: 'abcdefghijklmnopabcdefghijklmnop' })
    const response = await proxy(new NextRequest('https://app.sim.test/extension/workspace-1'))
    expect(response.headers.get('Content-Security-Policy')).toContain(
      'frame-ancestors chrome-extension://abcdefghijklmnopabcdefghijklmnop;'
    )
    expect(response.headers.has('X-Frame-Options')).toBe(false)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
    expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')

    const ordinary = await proxy(new NextRequest('https://app.sim.test/login'))
    expect(ordinary.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'self'")
    expect(ordinary.headers.get('X-Frame-Options')).toBe('SAMEORIGIN')
  })

  it.each([
    undefined,
    '',
    '*',
    'abcdefghijklmnopabcdefghijklmnop, https://evil.test',
    'a'.repeat(2048),
  ])(
    'refuses embedding with absent or invalid deployment configuration: %s',
    async (configured) => {
      setEnv({ BROWSER_EXTENSION_IDS: configured })
      const response = await proxy(new NextRequest('https://app.sim.test/extension'))
      expect(response.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'")
    }
  )
})

describe('chat embed policy', () => {
  afterEach(() => setEnv({ NEXT_PUBLIC_POSTHOG_HOST: undefined }))

  it('lets any site frame a chat and reach the runtime PostHog edge from it', async () => {
    setEnv({ NEXT_PUBLIC_POSTHOG_HOST: 'https://e.sim.test' })
    const response = await proxy(new NextRequest('https://app.sim.test/chat/support'))
    const policy = response.headers.get('Content-Security-Policy') ?? ''
    expect(policy).toContain('frame-ancestors *')
    expect(policy).toMatch(/connect-src[^;]* https:\/\/e\.sim\.test/)
    expect(policy).toMatch(/script-src[^;]* https:\/\/appsforoffice\.microsoft\.com/)
    expect(response.headers.has('X-Frame-Options')).toBe(false)
  })
})

const EXPOSED_HEADERS =
  'Retry-After, WWW-Authenticate, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, X-Request-Id, X-Run-Id'

function makeRequest(pathname: string, origin?: string): NextRequest {
  return new NextRequest(`https://app.sim.test${pathname}`, {
    headers: origin ? { origin } : undefined,
  })
}

describe('resolveApiCorsPolicy', () => {
  afterEach(() => setEnv({ TRUSTED_ORIGINS: undefined, BROWSER_EXTENSION_IDS: undefined }))

  it.each([
    ['another site', 'https://customer.example', false],
    ['a sibling subdomain', 'https://evil.sim.test', false],
    ['a lookalike host', 'https://app.sim.test.evil.example', false],
    ['another scheme', 'http://app.sim.test', false],
    ['a sandboxed frame', 'null', false],
    ['the app itself', 'https://app.sim.test', true],
    ['a trusted origin', 'https://portal.sim.test', true],
    ['its own extension', 'chrome-extension://abcdefghijklmnopabcdefghijklmnop', true],
  ])('lets %s call a chat, with cookies only when approved', (_, origin, credentials) => {
    setEnv({
      TRUSTED_ORIGINS: 'https://portal.sim.test',
      BROWSER_EXTENSION_IDS: 'abcdefghijklmnopabcdefghijklmnop',
    })
    for (const path of ['/api/chat/abc', '/api/chat/abc/otp', '/api/chat/abc/sso']) {
      const policy = resolveApiCorsPolicy(makeRequest(path, origin))
      expect(policy).toEqual({
        origin,
        credentials,
        methods: 'GET, POST, PUT, OPTIONS',
        headers: 'Content-Type, X-Requested-With, X-Sim-Stream-Protocol',
        exposeHeaders: EXPOSED_HEADERS,
      })
    }
  })

  it('drops credentials on embed policy when Origin header is absent (CORS spec invariant)', () => {
    const policy = resolveApiCorsPolicy(makeRequest('/api/chat/abc'))
    expect(policy.origin).toBe('*')
    expect(policy.credentials).toBe(false)
  })

  it('does not match the v2 execute rule for nested or runs paths', () => {
    const nested = resolveApiCorsPolicy(
      makeRequest('/api/v2/workflows/workflow-123/execute/extra', 'https://other.example')
    )
    expect(nested.origin).toBe('https://app.sim.test')
    const runs = resolveApiCorsPolicy(
      makeRequest('/api/v2/workflows/workflow-123/runs/run-1', 'https://other.example')
    )
    expect(runs.origin).toBe('https://app.sim.test')
  })

  it('exposes the response headers on every matched rule, so a new rule cannot drop them', () => {
    const paths = [
      '/api/auth/oauth2/token',
      '/api/mcp/copilot',
      '/api/chat/abc',
      '/api/workflows/wf/execute',
      '/api/v2/workflows/wf/execute',
      '/api/files/uploads',
    ]
    for (const path of paths) {
      expect(resolveApiCorsPolicy(makeRequest(path)).exposeHeaders).toBe(EXPOSED_HEADERS)
    }
  })

  it('never pairs wildcard origin with credentials (CORS spec invariant)', () => {
    const paths = [
      '/api/auth/oauth2/token',
      '/api/mcp/copilot',
      '/api/chat/abc',
      '/api/workflows/wf/execute',
      '/api/v2/workflows/wf/execute',
      '/api/files/uploads',
    ]
    for (const path of paths) {
      const policy = resolveApiCorsPolicy(makeRequest(path))
      if (policy.origin === '*') {
        expect(policy.credentials).toBe(false)
      }
    }
  })
})

describe('proxy on the dedicated MCP host', () => {
  function mcpRequest(pathname: string, method = 'POST') {
    return new NextRequest(`https://mcp.sim.test${pathname}`, {
      method,
      headers: { host: 'mcp.sim.test', origin: 'https://app.sim.test' },
    })
  }

  it('answers the endpoint preflight with the API CORS policy', () => {
    const response = proxy(mcpRequest('/mcp', 'OPTIONS'))
    expect(response.status).toBe(204)
    expect(response.headers.get('Access-Control-Allow-Origin')).toBe('https://app.sim.test')
    expect(response.headers.get('Access-Control-Allow-Headers')).toContain('Authorization')
  })

  it('passes on the length a client declared for an endpoint body Next.js will cut off', () => {
    const request = mcpRequest('/mcp')
    request.headers.set('content-length', String(10 * 1024 * 1024 + 1))
    expect(proxy(request).headers.get('x-middleware-request-x-sim-declared-body-length')).toBe(
      String(10 * 1024 * 1024 + 1)
    )
  })

  it('serves nothing else on the MCP host', () => {
    expect(proxy(mcpRequest('/login', 'GET')).status).toBe(404)
  })

  it.each(['', 'python-requests/2.32.3'])(
    'allows ownership verification with an automated user agent: %s',
    (userAgent) => {
      const request = mcpRequest('/.well-known/openai-apps-challenge', 'GET')
      if (userAgent) request.headers.set('user-agent', userAgent)
      expect(proxy(request).status).toBe(200)
      expect(proxy(mcpRequest('/.well-known/openai-apps-challenge/other', 'GET')).status).toBe(404)
    }
  )
})

describe('proxy indexing policy', () => {
  afterEach(resetEnvFlagsMock)

  const robotsTag = (pathname: string) =>
    proxy(new NextRequest(`https://self-hosted.example${pathname}`)).headers.get('X-Robots-Tag')

  it.each([
    '/login',
    '/signup',
    '/verify',
    '/oauth/consent',
    '/invite/example',
    '/desktop/auth',
    '/cli/auth',
    '/credential-groups/enroll/example',
    '/f/example',
    '/chat/example',
  ])('keeps Auth out of search results on every deployment: %s', (pathname) => {
    for (const isHosted of [false, true]) {
      setEnvFlags({ isHosted })
      expect(robotsTag(pathname)).toBe('noindex, nofollow')
    }
  })
})

describe('proxy matcher', () => {
  const matches = (path: string) =>
    unstable_doesMiddlewareMatch({ config, url: `https://sim.test${path}` })

  it('leaves the desktop raw upload routes unbuffered, so a whole file reaches the route', () => {
    expect(matches('/api/desktop/tool/import')).toBe(false)
    expect(matches('/api/desktop/tool/file')).toBe(false)
  })

  it('leaves the document snapshot persists unbuffered, so a whole snapshot reaches the route', () => {
    expect(matches('/api/internal/file-doc/persist')).toBe(false)
    expect(matches('/api/internal/project-file-doc/project-1/file-1/persist')).toBe(false)
    expect(matches('/api/internal/meeting-doc/meeting-1/notes/persist')).toBe(false)
  })

  it('leaves a workspace source apply and plan unbuffered, so a body past 10 MB reaches the route', () => {
    expect(matches('/api/v2/workspaces/ws-1/source')).toBe(false)
    expect(matches('/api/v2/workspaces/ws-1/source/plan')).toBe(false)
  })

  it('runs for the enterprise claim pages, so their CSP and indexing policy apply', () => {
    expect(matches('/enterprise/claim/claim-token')).toBe(true)
    expect(matches('/offers/claim/offer-id')).toBe(true)
  })

  it('still runs for every other API route', () => {
    expect(matches('/api/desktop/tool/claim')).toBe(true)
    expect(matches('/api/desktop/tool/import/other')).toBe(true)
    expect(matches('/api/workflows/wf-1/execute')).toBe(true)
    expect(matches('/api/files/upload')).toBe(true)
    expect(matches('/api/internal/project-file-doc/project-1/file-1/seed')).toBe(true)
    expect(matches('/api/internal/project-file-doc/project-1/file-1/persist/other')).toBe(true)
    expect(matches('/api/internal/file-doc/persist/other')).toBe(true)
    expect(matches('/api/internal/file-doc/seed')).toBe(true)
    expect(matches('/api/v2/workspaces/ws-1/source/blobs')).toBe(true)
    expect(matches('/api/v2/workspaces/ws-1/source/blobs/missing')).toBe(true)
  })
})

describe('API request bodies past the proxy limit', () => {
  const PROXY_LIMIT = 10 * 1024 * 1024
  const put = (headers: Record<string, string>) =>
    proxy(new NextRequest('https://app.sim.test/api/v2/widgets', { method: 'PUT', headers }))

  it('passes on the length the client declared, which Next.js rewrites once it cuts the body off', () => {
    const response = put({ 'content-length': String(PROXY_LIMIT + 1) })
    expect(response.headers.get('x-middleware-request-x-sim-declared-body-length')).toBe(
      String(PROXY_LIMIT + 1)
    )
  })

  it("drops a declared length the client sent itself, so it can't loosen a route's limit", () => {
    const response = put({ 'content-length': '20', 'x-sim-declared-body-length': '1' })
    const forwarded = response.headers.get('x-middleware-override-headers')?.split(',')
    expect(forwarded).toContain('content-length')
    expect(forwarded).not.toContain('x-sim-declared-body-length')
    expect(response.headers.get('x-middleware-request-x-sim-declared-body-length')).toBeNull()
  })

  it('leaves a body within the limit untouched', () => {
    const response = put({ 'content-length': String(PROXY_LIMIT) })
    expect(response.headers.get('x-middleware-override-headers')).toBeNull()
  })
})

describe('login callbacks with a session cookie', () => {
  function signedInLogin(callbackUrl: string) {
    const url = new URL('https://app.sim.test/login')
    url.searchParams.set('callbackUrl', callbackUrl)
    return new NextRequest(url, {
      headers: { cookie: 'better-auth.session_token=session-token.signature' },
    })
  }

  it('preserves the Zoom install callback when an expired session leaves a cookie', async () => {
    const response = await proxy(signedInLogin('/marketplace/zoom'))
    expect(response.headers.get('x-middleware-next')).toBe('1')
  })

  it('keeps the signed-in redirect for other Marketplace destinations', async () => {
    const response = await proxy(signedInLogin('/marketplace/zoom/other'))
    expect(response.headers.get('location')).toBe('https://app.sim.test/home')
  })

  it('shows the form so an OAuth client can reauthenticate its user', async () => {
    const response = await proxy(
      signedInLogin('/api/auth/oauth2/authorize?client_id=sim-cli&response_type=code')
    )
    expect(response.headers.get('location')).toBeNull()
  })

  it('sends a workspace account launch to the app instead of through sign-in', async () => {
    const response = await proxy(
      signedInLogin('/api/auth/oauth2/authorize?providerId=google-email&workspaceId=workspace-1')
    )
    expect(response.headers.get('location')).toBe('https://app.sim.test/home')
  })
})

describe('root path routing', () => {
  afterEach(resetEnvFlagsMock)

  const SESSION_COOKIE = 'better-auth.session_token=session-token.signature'
  const root = (search = '', cookie?: string) =>
    proxy(
      new NextRequest(`https://app.sim.test/${search}`, {
        headers: cookie ? { cookie } : undefined,
      })
    )

  it('sends a session cookie hint to the session-validating app entry, uncached', () => {
    for (const isHosted of [false, true]) {
      setEnvFlags({ isHosted })
      const response = root('', SESSION_COOKIE)
      expect(response.headers.get('location')).toBe('https://app.sim.test/home')
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(response.headers.get('vary')).toBe('Cookie')
    }
  })

  it('sends an anonymous self-hosted visitor to sign-in, with or without ?home', () => {
    setEnvFlags({ isHosted: false })
    for (const search of ['', '?home']) {
      const response = root(search)
      expect(response.headers.get('location')).toBe('https://app.sim.test/login')
      expect(response.headers.get('cache-control')).toBe('private, no-store')
    }
  })

  it('lets an anonymous hosted visitor reach the homepage route', () => {
    setEnvFlags({ isHosted: true })
    expect(root().headers.get('location')).toBeNull()
  })

  it('refuses a scanner at the homepage before the website is fetched', () => {
    setEnvFlags({ isHosted: true })
    const response = proxy(
      new NextRequest('https://app.sim.test/', { headers: { 'user-agent': 'sqlmap/1.7' } })
    )
    expect(response.status).toBe(403)
  })

  it('lets a signed-in hosted visitor open the homepage with ?home', () => {
    setEnvFlags({ isHosted: true })
    expect(root('?home', SESSION_COOKIE).headers.get('location')).toBeNull()
  })
})

describe('cookie-authenticated API mutations from other origins', () => {
  afterEach(() => setEnv({ TRUSTED_ORIGINS: undefined, BROWSER_EXTENSION_IDS: undefined }))

  const SESSION_COOKIE = 'better-auth.session_token=session-token.signature'
  const CHAT_COOKIE = `${deploymentAuthCookieName('chat', '1')}=token`
  const mutate = (headers: Record<string, string>, method = 'POST') =>
    proxy(
      new NextRequest('https://app.sim.test/api/workspaces', {
        method,
        headers: { 'content-type': 'text/plain', ...headers },
        body: method === 'DELETE' ? undefined : '{"name":"Forged"}',
      })
    )

  it.each([
    ['a sibling subdomain', { 'sec-fetch-site': 'same-site', origin: 'https://evil.sim.test' }],
    ['another site', { 'sec-fetch-site': 'cross-site', origin: 'https://attacker.example' }],
    ['a sandboxed frame', { 'sec-fetch-site': 'cross-site', origin: 'null' }],
    ['a sibling subdomain without Origin', { 'sec-fetch-site': 'same-site' }],
    ['an older browser sending only Origin', { origin: 'https://evil.sim.test' }],
  ])('refuses a session mutation from %s', async (_, headers) => {
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      const response = await mutate({ cookie: SESSION_COOKIE, ...headers }, method)
      expect(response.status).toBe(403)
    }
  })

  it.each([
    ['the app itself', { 'sec-fetch-site': 'same-origin', origin: 'https://app.sim.test' }],
    ['the address bar or desktop main process', { 'sec-fetch-site': 'none' }],
    ['a client that is not a browser page', {}],
    [
      'the app served on its own host behind a proxy',
      {
        'sec-fetch-site': 'same-site',
        origin: 'http://alias.sim.test',
        'x-forwarded-host': 'alias.sim.test',
        'x-forwarded-proto': 'http',
      },
    ],
  ])('lets a session mutation from %s through', async (_, headers) => {
    const response = await mutate({ cookie: SESSION_COOKIE, ...headers })
    expect(response.status).toBe(200)
  })

  it('lets an origin in TRUSTED_ORIGINS through', async () => {
    setEnv({ TRUSTED_ORIGINS: 'https://www.sim.test, https://other.sim.test' })
    const response = await mutate({
      cookie: SESSION_COOKIE,
      'sec-fetch-site': 'same-site',
      origin: 'https://other.sim.test',
    })
    expect(response.status).toBe(200)
  })

  it("lets the deployment's own browser extension through", async () => {
    setEnv({ BROWSER_EXTENSION_IDS: 'abcdefghijklmnopabcdefghijklmnop' })
    const response = await mutate({
      cookie: SESSION_COOKIE,
      'sec-fetch-site': 'cross-site',
      origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop',
    })
    expect(response.status).toBe(200)
  })

  it('leaves requests without a session cookie to their own authentication', async () => {
    const response = await mutate({
      'sec-fetch-site': 'cross-site',
      origin: 'https://customer.example',
    })
    expect(response.status).toBe(200)
  })

  const post = (path: string, cookie: string, site = 'same-site') =>
    proxy(
      new NextRequest(`https://app.sim.test${path}`, {
        method: 'POST',
        headers: { cookie, 'sec-fetch-site': site, origin: 'https://portal.sim.test' },
      })
    )

  it.each([
    ['a public chat', '/api/chat/support'],
    ['a SAML sign-in callback', '/api/auth/sso/saml2/callback/okta'],
    ['a webhook trigger', '/api/webhooks/trigger/inbound'],
  ])("lets another page post to %s, without the visitor's sign-in", (_, path) => {
    const cookies = [CHAT_COOKIE, SESSION_COOKIE, `__Secure-${SESSION_COOKIE}`]
    for (const cookie of [...cookies, cookies.join('; ')]) {
      const response = post(path, `theme=dark; ${cookie}`)
      expect(response.status).toBe(200)
      expect(response.headers.get('x-middleware-override-headers')?.split(',')).toContain('cookie')
      expect(response.headers.get('x-middleware-request-cookie')).toBe('theme=dark')
    }
  })

  it('keeps chat access for a trusted origin', () => {
    setEnv({ TRUSTED_ORIGINS: 'https://portal.sim.test' })
    const response = post('/api/chat/support', CHAT_COOKIE)
    expect(response.headers.get('x-middleware-override-headers')).toBeNull()
  })

  it("keeps the visitor signed in on the app's own chat page", () => {
    const response = post('/api/chat/support', `${CHAT_COOKIE}; ${SESSION_COOKIE}`, 'same-origin')
    expect(response.headers.get('x-middleware-override-headers')).toBeNull()
  })

  it.each(['/api/chat/manage/1', '/api/auth/sign-out', '/api/webhooks'])(
    'still refuses another page posting to %s',
    (path) => {
      expect(post(path, SESSION_COOKIE).status).toBe(403)
    }
  )

  it.each([
    ['an API key', { 'x-api-key': 'sk-sim-key' }],
    ['a bearer token', { authorization: 'Bearer token' }],
  ])(
    'leaves a request authenticated by %s to that credential, cookie or not',
    async (_, headers) => {
      const response = await mutate({
        cookie: SESSION_COOKIE,
        'sec-fetch-site': 'cross-site',
        origin: 'https://customer.example',
        ...headers,
      })
      expect(response.status).toBe(200)
    }
  )

  it('leaves reads alone', async () => {
    const response = await proxy(
      new NextRequest('https://app.sim.test/api/workspaces', {
        headers: {
          cookie: SESSION_COOKIE,
          'sec-fetch-site': 'same-site',
          origin: 'https://evil.sim.test',
        },
      })
    )
    expect(response.status).toBe(200)
  })
})

describe('unsubscribe links', () => {
  const LINK = `/unsubscribe?${new URLSearchParams({ token: 'v2:1:marketing:nonce:mac', email: 'person@example.com' })}`
  const SESSION_COOKIE = 'better-auth.session_token=session-token.signature'

  it('sends a one-click POST from a mail provider to the unsubscribe API, signed out', () => {
    const response = proxy(
      new NextRequest(`https://app.sim.test${LINK}`, {
        method: 'POST',
        headers: {
          cookie: `theme=dark; ${SESSION_COOKIE}`,
          'content-type': 'application/x-www-form-urlencoded',
        },
        body: 'List-Unsubscribe=One-Click',
      })
    )
    const rewrite = new URL(response.headers.get('x-middleware-rewrite') ?? '')
    expect(rewrite.pathname).toBe('/api/users/me/settings/unsubscribe')
    expect(rewrite.search).toBe(new URL(`https://app.sim.test${LINK}`).search)
    expect(response.headers.get('x-middleware-request-cookie')).toBe('theme=dark')
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  })

  it('renders the preferences page for a browser opening the link', () => {
    const response = proxy(new NextRequest(`https://app.sim.test${LINK}`))
    expect(response.headers.has('x-middleware-rewrite')).toBe(false)
    expect(response.headers.get('Referrer-Policy')).toBe('no-referrer')
  })

  it.each([
    '/reset-password?token=abc',
    '/invite/inv-1?token=abc',
    '/offers/claim/offer-1?token=abc',
    '/enterprise/claim/offer-1?token=abc',
    '/login?callbackUrl=%2Finvite%2Finv-1%3Ftoken%3Dabc&invite_flow=true',
    '/signup?callbackUrl=%2Foffers%2Fclaim%2Foffer-1%3Ftoken%3Dabc&invite_flow=true',
    '/verify?sendCode=true&redirectAfter=%2Finvite%2Finv-1%3Ftoken%3Dabc',
  ])('keeps the token in %s out of the Referer header', (path) => {
    expect(
      proxy(new NextRequest(`https://app.sim.test${path}`)).headers.get('Referrer-Policy')
    ).toBe('no-referrer')
  })
})
