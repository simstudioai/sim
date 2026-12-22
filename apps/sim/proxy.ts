import { createLogger } from '@sim/logger'
import { getSessionCookie } from 'better-auth/cookies'
import { type NextRequest, NextResponse } from 'next/server'
import { resolveSimMcpHostPath } from '@/lib/api/mcp/host-routing'
import { SIM_MCP_ROUTE_PATH } from '@/lib/api/mcp/urls'
import {
  dropSignInCookies,
  foreignSessionMutationResponse,
  getRequestHost,
  isApprovedOrigin,
  isForeignMutation,
  isForeignSessionMutation,
} from '@/lib/core/security/csrf'
import { getBrowserExtensionOrigins, getNewTabOrigins } from '@/lib/core/security/extension'
import {
  DECLARED_BODY_LENGTH_HEADER,
  PROXY_CLIENT_MAX_BODY_BYTES,
} from '@/lib/core/utils/proxied-body'
import { isAuthSurfacePath } from '@/lib/navigation/auth-surfaces'
import { SIM_NEW_TAB_PATH } from '@/lib/navigation/browser-extension'
import {
  APP_ENTRY_PATH,
  isAppSurfacePath,
  isNoindexPath,
  isTokenLinkPath,
  ZOOM_MARKETPLACE_PATH,
} from '@/lib/navigation/paths'
import { isOAuthAuthorizationCallback, resolveAuthRedirect } from '@/app/(auth)/auth-redirect'
import { getEnv } from './lib/core/config/env'
import { isAuthDisabled, isHosted } from './lib/core/config/env-flags'
import { generateRuntimeChatEmbedCSP, generateRuntimeCSP } from './lib/core/security/csp'
import { getClientIp } from './lib/core/utils/request'
import { isNonCanonicalSimHost } from './lib/core/utils/urls'

const logger = createLogger('Proxy')

/**
 * Where a List-Unsubscribe header points. A mail provider's one-click unsubscribe (RFC 8058) POSTs
 * to that same address, so the POST goes to the unsubscribe API, as a signed-out request.
 */
const UNSUBSCRIBE_PAGE_PATH = '/unsubscribe'
const UNSUBSCRIBE_API_PATH = '/api/users/me/settings/unsubscribe'

export interface CorsPolicy {
  origin: string
  credentials: boolean
  methods: string
  headers: string
  /** Response headers a browser client may read; omitted leaves the CORS default. */
  exposeHeaders?: string
}

/**
 * Every method the `/api` surface actually answers, for the default CORS policy.
 *
 * Hand-written rather than derived from the contract registry because this
 * module is edge middleware: importing `lib/api/contracts` would pull Zod and
 * the whole contract tree into the middleware bundle. Nothing enforces the
 * correspondence — the per-route `CORS_RULES` entries below are unenforced the
 * same way — so a contract that introduces a new method must add it here in the
 * same change. This list previously omitted `PATCH` while 17 v2 operations used
 * it, so a browser preflight for any of them failed.
 *
 * `HEAD` is included because Next answers it from each route's `GET` handler,
 * which the route builders permit via `methodMatchesContract`.
 */
const DEFAULT_API_ALLOWED_METHODS = 'GET,HEAD,POST,PUT,PATCH,DELETE,OPTIONS'

/**
 * Response headers the `/api` surface sets that a browser client must be able to read.
 *
 * Without `Access-Control-Expose-Headers` a browser can read only the six
 * CORS-safelisted response headers, so everything here is on the wire but
 * invisible to `fetch()` — the rate-limit budget, the retry delay a 429 or 503
 * asks the caller to observe, and the ids needed to correlate a run or a support
 * report. Server-to-server callers are unaffected, which is why the gap is easy
 * to miss.
 */
const DEFAULT_API_EXPOSED_HEADERS =
  'Retry-After, WWW-Authenticate, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset, X-Request-Id, X-Run-Id'

/**
 * Every API policy allows these. `X-Sim-Client-Info` is here rather than on one
 * policy because every official client sends it on every request.
 */
const BASE_API_ALLOWED_HEADERS = [
  'X-CSRF-Token',
  'X-Requested-With',
  'Accept',
  'Accept-Version',
  'Content-Length',
  'Content-MD5',
  'Content-Type',
  'Date',
  'X-Api-Version',
  'X-API-Key',
  'Authorization',
  'X-Sim-Client-Info',
] as const

function allowedHeaders(...extra: string[]): string {
  return [...BASE_API_ALLOWED_HEADERS, ...extra].join(', ')
}

const DEFAULT_API_ALLOWED_HEADERS = allowedHeaders()

const WORKFLOW_EXECUTE_HEADERS = allowedHeaders(
  'X-Execution-Id',
  'X-Execution-Mode',
  'X-Execution-Timeout-Seconds'
)

/** v2 execute: run identity and modes use the v2 wire names while streaming negotiates its protocol. */
const WORKFLOW_EXECUTE_V2_HEADERS = allowedHeaders('X-Run-Id', 'X-Sim-Stream-Protocol')

/** Subpaths under /api/chat/* that serve the workspace UI, not embeds. */
const EMBED_RESERVED_SEGMENTS = new Set(['manage', 'validate'])

/** True for /api/chat/[identifier] and any deeper subroute. */
function isEmbedPath(pathname: string): boolean {
  const segments = pathname.split('/')
  if (segments.length < 4) return false
  if (segments[1] !== 'api') return false
  if (segments[2] !== 'chat') return false
  const identifier = segments[3]
  if (!identifier || EMBED_RESERVED_SEGMENTS.has(identifier)) return false
  return true
}

/**
 * Public endpoints that other sites' pages may post to: chat embeds, webhook triggers, and SAML
 * responses from an identity provider. None needs the visitor's sign-in, except a protected chat,
 * which answers such a post as signed out.
 */
function acceptsForeignPosts(pathname: string): boolean {
  return (
    isEmbedPath(pathname) ||
    pathname.startsWith('/api/webhooks/trigger/') ||
    pathname.startsWith('/api/auth/sso/saml2/')
  )
}

interface CorsRule {
  match: (pathname: string) => boolean
  policy: (request: NextRequest) => CorsPolicy
}

const CORS_RULES: readonly CorsRule[] = [
  {
    match: (p) => p.startsWith('/api/auth/oauth2/'),
    policy: () => ({
      origin: '*',
      credentials: false,
      methods: 'GET, POST, OPTIONS',
      headers: 'Content-Type, Authorization, Accept',
    }),
  },
  {
    match: (p) => p.startsWith('/api/auth/.well-known/'),
    policy: () => ({
      origin: '*',
      credentials: false,
      methods: 'GET, OPTIONS',
      headers: 'Content-Type, Accept',
    }),
  },
  {
    match: (p) => p === '/api/mcp/copilot',
    policy: () => ({
      origin: '*',
      credentials: false,
      methods: 'GET, POST, OPTIONS, DELETE',
      headers: 'Content-Type, Authorization, X-API-Key, X-Requested-With, Accept',
    }),
  },
  {
    match: (p) => isEmbedPath(p),
    policy: (request) => {
      const requestOrigin = request.headers.get('origin')
      return {
        origin: requestOrigin || '*',
        credentials: requestOrigin !== null && isApprovedOrigin(request, requestOrigin),
        methods: 'GET, POST, PUT, OPTIONS',
        headers: 'Content-Type, X-Requested-With, X-Sim-Stream-Protocol',
      }
    },
  },
  {
    match: (p) => /^\/api\/workflows\/[^/]+\/execute$/.test(p),
    policy: () => ({
      origin: '*',
      credentials: false,
      methods: 'GET,POST,OPTIONS,PUT',
      headers: WORKFLOW_EXECUTE_HEADERS,
    }),
  },
  {
    // Mirrors the v1 rule: public execute endpoints are wildcard-origin and
    // credential-free — the default credentialed policy would both block
    // browser API-key calls and open a cookie-bearing CSRF surface.
    match: (p) => /^\/api\/v2\/workflows\/[^/]+\/execute$/.test(p),
    policy: () => ({
      origin: '*',
      credentials: false,
      methods: 'POST,OPTIONS',
      headers: WORKFLOW_EXECUTE_V2_HEADERS,
    }),
  },
]

/**
 * Single source of truth for /api/* CORS — resolved at request time, not baked at build.
 *
 * The exposed-header list is applied to every policy, matched rule or fallback,
 * because the headers it names are set by the same shared route machinery on
 * every route. A rule opts out by spelling `exposeHeaders: undefined`; carrying
 * the list per rule instead is how `/api/v2/workflows/{workflowId}/execute` — the only
 * route that emits `X-Run-Id`, and wildcard-origin precisely so browsers can
 * call it — ended up unable to hand a browser the run id or a 429's
 * `Retry-After`.
 */
export function resolveApiCorsPolicy(request: NextRequest): CorsPolicy {
  const { pathname } = request.nextUrl
  for (const rule of CORS_RULES) {
    if (rule.match(pathname)) {
      return { exposeHeaders: DEFAULT_API_EXPOSED_HEADERS, ...rule.policy(request) }
    }
  }
  return {
    origin: getEnv('NEXT_PUBLIC_APP_URL') || 'http://localhost:3001',
    credentials: true,
    methods: DEFAULT_API_ALLOWED_METHODS,
    headers: DEFAULT_API_ALLOWED_HEADERS,
    exposeHeaders: DEFAULT_API_EXPOSED_HEADERS,
  }
}

const CORS_PREFLIGHT_MAX_AGE = '86400'

function applyCorsHeaders(response: NextResponse, policy: CorsPolicy): void {
  response.headers.set('Access-Control-Allow-Origin', policy.origin)
  response.headers.set('Access-Control-Allow-Credentials', String(policy.credentials))
  response.headers.set('Access-Control-Allow-Methods', policy.methods)
  response.headers.set('Access-Control-Allow-Headers', policy.headers)
  if (policy.exposeHeaders) {
    response.headers.set('Access-Control-Expose-Headers', policy.exposeHeaders)
  }
  if (policy.origin !== '*') {
    response.headers.set('Vary', 'Origin')
  }
}

/** Next's auto-OPTIONS doesn't carry middleware headers, so we answer preflight here. */
function buildPreflightResponse(policy: CorsPolicy): NextResponse {
  const response = new NextResponse(null, { status: 204 })
  applyCorsHeaders(response, policy)
  response.headers.set('Access-Control-Max-Age', CORS_PREFLIGHT_MAX_AGE)
  return response
}

const SUSPICIOUS_UA_PATTERNS = [
  /^\s*$/, // Empty user agents
  /\.\./, // Path traversal attempt
  /<\s*script/i, // Potential XSS payloads
  /^\(\)\s*{/, // Command execution attempt
  /\b(sqlmap|nikto|gobuster|dirb|nmap)\b/i, // Known scanning tools
] as const

/**
 * Resolves legacy homepage aliases and authentication-based root redirects. A session cookie is
 * only a hint, so a signed-in visitor goes to the app entry, which validates the session. Hosted
 * deployments answer an anonymous `/` (and `/?home`, the homepage for signed-in visitors) from the
 * public website through the root route handler; self-hosted deployments have no website and go
 * straight to sign-in.
 */
function handleRootPathRedirects(
  request: NextRequest,
  hasActiveSession: boolean
): NextResponse | null {
  const url = request.nextUrl

  if (url.pathname !== '/sim' && url.pathname.toLowerCase() === '/sim') {
    const destination = url.clone()
    destination.pathname = '/'
    return NextResponse.redirect(destination, 308)
  }

  if (url.pathname !== '/') return null

  if (!isHosted) {
    return NextResponse.redirect(new URL(hasActiveSession ? APP_ENTRY_PATH : '/login', request.url))
  }

  if (hasActiveSession && !url.searchParams.has('home')) {
    return NextResponse.redirect(new URL(APP_ENTRY_PATH, request.url))
  }

  return null
}

/**
 * Handles invitation link redirects for unauthenticated users
 */
function handleInvitationRedirects(
  request: NextRequest,
  hasActiveSession: boolean
): NextResponse | null {
  if (!request.nextUrl.pathname.startsWith('/invite/')) {
    return null
  }

  if (
    !hasActiveSession &&
    !request.nextUrl.pathname.endsWith('/login') &&
    !request.nextUrl.pathname.endsWith('/signup') &&
    !request.nextUrl.search.includes('callbackUrl')
  ) {
    const token = request.nextUrl.searchParams.get('token')
    const inviteId = request.nextUrl.pathname.split('/').pop()
    const callbackParam = encodeURIComponent(`/invite/${inviteId}${token ? `?token=${token}` : ''}`)
    return NextResponse.redirect(
      new URL(`/login?callbackUrl=${callbackParam}&invite_flow=true`, request.url)
    )
  }
  const response = NextResponse.next()
  response.headers.set('Content-Security-Policy', generateRuntimeCSP())
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('X-Frame-Options', 'SAMEORIGIN')
  return response
}

/**
 * Handles security filtering for suspicious user agents
 */
function handleSecurityFiltering(request: NextRequest): NextResponse | null {
  const userAgent = request.headers.get('user-agent') || ''
  const { pathname } = request.nextUrl
  const isWebhookEndpoint =
    pathname.startsWith('/api/webhooks/trigger/') ||
    pathname.startsWith('/api/webhooks/tiktok') ||
    pathname.startsWith('/api/webhooks/agentmail')
  const isMcpEndpoint = pathname.startsWith('/api/mcp/')
  const isDiscoveryEndpoint =
    pathname.startsWith('/.well-known/oauth-authorization-server') ||
    pathname.startsWith('/.well-known/oauth-protected-resource') ||
    pathname === '/.well-known/openai-apps-challenge' ||
    pathname === '/.well-known/api-catalog' ||
    pathname.startsWith('/oidc/workload/')
  const isSuspicious = SUSPICIOUS_UA_PATTERNS.some((pattern) => pattern.test(userAgent))

  // Block suspicious requests, but exempt machine-to-machine endpoints that may
  // legitimately omit User-Agent headers (webhooks, MCP calls, and protocol discovery).
  if (isSuspicious && !isWebhookEndpoint && !isMcpEndpoint && !isDiscoveryEndpoint) {
    // Scanner traffic (empty or tool user agents probing /admin.php etc.); the 403 is the response.
    logger.debug('Blocked suspicious request', {
      userAgent,
      ip: getClientIp(request),
      url: request.url,
      method: request.method,
      pattern: SUSPICIOUS_UA_PATTERNS.find((pattern) => pattern.test(userAgent))?.toString(),
    })

    return new NextResponse(null, {
      status: 403,
      statusText: 'Forbidden',
      headers: {
        'Content-Type': 'text/plain',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Content-Security-Policy': "default-src 'none'",
        'Cache-Control': 'no-store, no-cache, must-revalidate, proxy-revalidate',
        Pragma: 'no-cache',
        Expires: '0',
      },
    })
  }

  return null
}

export function proxy(request: NextRequest) {
  const url = request.nextUrl

  const mcpPath = resolveSimMcpHostPath(request.headers.get('host'), url.pathname)
  if (mcpPath === 'not_found') return new NextResponse(null, { status: 404 })
  if (mcpPath && mcpPath !== url.pathname) {
    const rewrite = NextResponse.rewrite(
      new URL(`${mcpPath}${url.search}`, request.url),
      forwardDeclaredBodyLength(request) ? { request } : undefined
    )
    if (mcpPath !== SIM_MCP_ROUTE_PATH) return rewrite
    /** The endpoint keeps the `/api` CORS policy it has on the app host; its metadata sets its own. */
    const policy = resolveApiCorsPolicy(request)
    if (request.method === 'OPTIONS') return buildPreflightResponse(policy)
    applyCorsHeaders(rewrite, policy)
    return rewrite
  }

  if (url.pathname.startsWith('/api/')) {
    const policy = resolveApiCorsPolicy(request)
    if (request.method === 'OPTIONS') {
      return buildPreflightResponse(policy)
    }
    const isPublic = acceptsForeignPosts(url.pathname)
    if (!isPublic && isForeignSessionMutation(request)) {
      logger.warn('Refused a session request from an unapproved origin', {
        method: request.method,
        path: url.pathname,
        origin: request.headers.get('origin'),
        fetchSite: request.headers.get('sec-fetch-site'),
      })
      const refused = foreignSessionMutationResponse()
      applyCorsHeaders(refused, policy)
      return refused
    }
    const isAnonymous = isPublic && isForeignMutation(request)
    if (isAnonymous) dropSignInCookies(request)
    const declaresLength = forwardDeclaredBodyLength(request)
    const response = NextResponse.next(isAnonymous || declaresLength ? { request } : undefined)
    applyCorsHeaders(response, policy)
    return response
  }

  if (url.pathname === UNSUBSCRIBE_PAGE_PATH && request.method === 'POST') {
    dropSignInCookies(request)
    const api = new URL(`${UNSUBSCRIBE_API_PATH}${url.search}`, request.url)
    return applyPathPolicies(request, NextResponse.rewrite(api, { request }))
  }

  const sessionCookie = getSessionCookie(request)
  const hasActiveSession = isAuthDisabled || !!sessionCookie

  const redirect = handleRootPathRedirects(request, hasActiveSession)
  if (redirect) {
    if (url.pathname === '/') {
      redirect.headers.set('Cache-Control', 'private, no-store')
      redirect.headers.set('Vary', 'Cookie')
    }
    return applyPathPolicies(request, redirect)
  }

  /** The root route handler sets its own headers for the website's HTML or its fallback. */
  if (url.pathname === '/') {
    return applyPathPolicies(request, handleSecurityFiltering(request) ?? NextResponse.next())
  }

  if (url.pathname === '/login' || url.pathname === '/signup') {
    const { rawCallbackUrl } = resolveAuthRedirect({
      redirect: url.searchParams.get('redirect'),
      callbackUrl: url.searchParams.get('callbackUrl'),
      inviteFlow: url.searchParams.get('invite_flow'),
    })
    /** The Zoom install page already checked the session. A stale cookie must not lose its callback. */
    const allowReauthentication =
      !isAuthDisabled &&
      (rawCallbackUrl === ZOOM_MARKETPLACE_PATH ||
        isOAuthAuthorizationCallback(rawCallbackUrl, url.origin))
    if (hasActiveSession && !allowReauthentication) {
      return applyPathPolicies(request, NextResponse.redirect(new URL(APP_ENTRY_PATH, request.url)))
    }
    const response = NextResponse.next()
    response.headers.set('Content-Security-Policy', generateRuntimeCSP())
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('X-Frame-Options', 'SAMEORIGIN')
    return applyPathPolicies(request, response)
  }

  // Chat pages are publicly accessible embeds; next.config.ts sets their other embed headers.
  if (url.pathname.startsWith('/chat/')) {
    const response = NextResponse.next()
    response.headers.set('Content-Security-Policy', generateRuntimeChatEmbedCSP())
    return applyPathPolicies(request, response)
  }

  if (url.pathname === '/extension' || url.pathname.startsWith('/extension/')) {
    const response = NextResponse.next()
    response.headers.set(
      'Content-Security-Policy',
      generateRuntimeCSP(
        url.pathname === SIM_NEW_TAB_PATH ? getNewTabOrigins() : getBrowserExtensionOrigins()
      )
    )
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('Cache-Control', 'private, no-store')
    response.headers.set('Referrer-Policy', 'no-referrer')
    response.headers.set('X-Robots-Tag', 'noindex, nofollow')
    return response
  }

  if (isAppSurfacePath(url.pathname)) {
    if (!hasActiveSession) {
      return applyPathPolicies(request, NextResponse.redirect(new URL('/login', request.url)))
    }
    const response = NextResponse.next()
    response.headers.set('Content-Security-Policy', generateRuntimeCSP())
    response.headers.set('X-Content-Type-Options', 'nosniff')
    response.headers.set('X-Frame-Options', 'SAMEORIGIN')
    return applyPathPolicies(request, response)
  }

  const invitationRedirect = handleInvitationRedirects(request, hasActiveSession)
  if (invitationRedirect) return applyPathPolicies(request, invitationRedirect)

  const securityBlock = handleSecurityFiltering(request)
  if (securityBlock) return applyPathPolicies(request, securityBlock)

  const response = NextResponse.next()
  response.headers.set('Content-Security-Policy', generateRuntimeCSP())
  response.headers.set('X-Content-Type-Options', 'nosniff')
  response.headers.set('X-Frame-Options', 'SAMEORIGIN')

  return applyPathPolicies(request, response)
}

/**
 * Next.js cuts a body past {@link PROXY_CLIENT_MAX_BODY_BYTES} off and rewrites `content-length` to
 * the bytes it kept, so the route would parse a truncated body and answer 400. The declared length
 * goes on under {@link DECLARED_BODY_LENGTH_HEADER}, which the route's size check reads, so it
 * answers 413 instead. A copy the client sent is removed, never trusted. True when the request's
 * headers changed and have to be forwarded.
 */
function forwardDeclaredBodyLength(request: NextRequest): boolean {
  const supplied = request.headers.has(DECLARED_BODY_LENGTH_HEADER)
  request.headers.delete(DECLARED_BODY_LENGTH_HEADER)
  const declared = Number(request.headers.get('content-length'))
  if (declared > PROXY_CLIENT_MAX_BODY_BYTES) {
    request.headers.set(DECLARED_BODY_LENGTH_HEADER, String(declared))
    return true
  }
  return supplied
}

/**
 * Sets the headers a page gets for its path. Keeps non-production sim.ai deployments, and app and
 * utility surfaces on every deployment, out of search results. Applies to redirects too, so a
 * signed-out crawler bounced from `/workspace/*` to `/login` sees the directive.
 *
 * `noindex` rather than a robots.txt `Disallow` is deliberate: a disallowed URL
 * can still be indexed when linked externally, and blocking the crawl stops
 * search engines from ever seeing the directive that removes pages already in
 * the index. robots.txt is excluded from this proxy's matcher so it keeps
 * serving the crawlable rules this header depends on (on Sim Cloud the public
 * website answers it).
 *
 * Pages opened from a tokened email link send no Referer, so the token never leaves in one.
 */
function applyPathPolicies(request: NextRequest, response: NextResponse): NextResponse {
  const host = getRequestHost(request)

  const { pathname } = request.nextUrl
  if (isNonCanonicalSimHost(host) || isNoindexPath(pathname) || isAuthSurfacePath(pathname)) {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow')
  }
  if (isTokenLinkPath(pathname)) {
    response.headers.set('Referrer-Policy', 'no-referrer')
  }

  return response
}

export const config = {
  matcher: [
    '/', // Session hint and self-hosted sign-in redirects; the root route serves the rest
    '/w', // Legacy /w redirect
    '/w/:path*', // Legacy /w/* redirects
    '/workspace/:path*', // New workspace routes
    '/home', // App entry
    '/o', // Organization surface
    '/o/:path*',
    '/login',
    '/signup',
    '/invite/:path*', // Match invitation routes
    // Runtime CORS. The desktop's raw upload routes, the realtime relay's document persists and a
    // workspace source apply or plan are left out: running the proxy makes Next buffer the body,
    // cutting it off at its 10 MB proxy limit, and those bodies are whole files, document
    // snapshots or a workspace's source (each route caps its own body).
    '/api/((?!desktop/tool/(?:import|file)$|internal/file-doc/persist$|internal/(?:project-file-doc|meeting-doc)/[^/]+/[^/]+/persist$|v2/workspaces/[^/]+/source(?:/plan)?$).*)',
    // Static public assets; Next's image optimizer fetches them without a User-Agent.
    '/((?!api/|api$|_next/static|_next/image|ingest|favicon.ico|apple-touch-icon.png|logo/|static/|favicon/|robots.txt).*)',
  ],
}
