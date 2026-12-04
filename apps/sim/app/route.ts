import { createLogger } from '@sim/logger'
import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { fetchWebsiteHomepage } from '@/lib/website/homepage'

export const dynamic = 'force-dynamic'

const logger = createLogger('WebsiteHomepage')

/**
 * Who reaches this handler is decided in the proxy: a session cookie hint goes to the app entry,
 * and a self-hosted deployment goes to sign-in. Whether `/` redirects depends on the visitor's
 * cookies, so no response here may be stored and replayed to someone else.
 */
const HOMEPAGE_HEADERS = {
  'Cache-Control': 'private, no-store',
  Vary: 'Cookie',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
} as const

const FALLBACK_HTML =
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sim</title><p>Sim is temporarily unavailable. Please try again shortly.</p><p><a href="/login">Sign in</a></p></html>'

/**
 * The anonymous homepage on Sim Cloud: the public website's static root, fetched privately from
 * `LANDING_INTERNAL_ORIGIN`. Without a website to show (self-hosted, or the origin unset), `/` is
 * sign-in. When the website cannot be fetched, a minimal page offers sign-in rather than an error.
 */
export const GET = withRouteHandler(async () => {
  const origin = isHosted ? env.LANDING_INTERNAL_ORIGIN : undefined
  if (!origin) {
    return new Response(null, {
      status: 307,
      headers: { ...HOMEPAGE_HEADERS, Location: '/login' },
    })
  }

  const homepage = await fetchWebsiteHomepage(origin)
  if (!homepage.ok) {
    logger.warn('Website homepage unavailable', { reason: homepage.reason })
    return new Response(FALLBACK_HTML, {
      status: 503,
      headers: {
        ...HOMEPAGE_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy':
          "default-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'",
        'Retry-After': '60',
        'X-Robots-Tag': 'noindex',
      },
    })
  }

  return new Response(new Uint8Array(homepage.html), {
    headers: {
      ...HOMEPAGE_HEADERS,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Security-Policy': homepage.contentSecurityPolicy,
    },
  })
})
