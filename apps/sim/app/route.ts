import { createLogger } from '@sim/logger'
import { SIM_SITE_URL } from '@sim/utils/site'
import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { acceptsMarkdown, getWebsiteHomepage } from '@/lib/website/homepage'

export const dynamic = 'force-dynamic'

const logger = createLogger('WebsiteHomepage')

/**
 * Who reaches this handler is decided in the proxy: a session cookie hint goes to the app entry,
 * and a self-hosted deployment goes to sign-in. Whether `/` redirects depends on the visitor's
 * cookies, and its format on their `Accept`, so no response here may be stored and replayed to
 * someone else.
 */
const HOMEPAGE_HEADERS = {
  'Cache-Control': 'private, no-store',
  Vary: 'Accept, Cookie',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
} as const

/** Nothing on the fallback page loads anything. */
const FALLBACK_POLICY =
  "default-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"

const FALLBACK_HTML =
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sim</title><p>Sim is temporarily unavailable. Please try again shortly.</p><p><a href="/login">Sign in</a></p></html>'

/** Each kind of website trouble is logged at most this often; visitors meanwhile get the same answer. */
const FAILURE_LOG_INTERVAL_MS = 60_000

function throttledWarning(message: string): (details: Record<string, string>) => void {
  let lastLoggedAt = Number.NEGATIVE_INFINITY
  return (details) => {
    const now = Date.now()
    if (now - lastLoggedAt < FAILURE_LOG_INTERVAL_MS) return
    lastLoggedAt = now
    logger.warn(message, details)
  }
}

const warnUnavailable = throttledWarning('Website homepage unavailable')
const warnStale = throttledWarning('Serving a stale website homepage')
const warnMarkdownUnavailable = throttledWarning('Website Markdown homepage unavailable')

/**
 * The anonymous homepage on Sim Cloud: the public website's static root, fetched privately from
 * `LANDING_INTERNAL_ORIGIN` and cached briefly; a client that asks for Markdown gets the
 * website's Markdown copy, pointing at the HTML page as canonical, or the HTML page when the
 * Markdown copy cannot be fetched. Without a website to show
 * (self-hosted, or the origin unset or empty while the website is disabled), `/` is sign-in. When
 * the website cannot be fetched and no recent copy remains, a minimal page offers sign-in rather
 * than an error.
 */
export const GET = withRouteHandler(
  async (request) => {
    const origin = isHosted ? env.LANDING_INTERNAL_ORIGIN : undefined
    if (!origin) {
      return new Response(null, {
        status: 307,
        headers: { ...HOMEPAGE_HEADERS, Location: '/login' },
      })
    }

    if (acceptsMarkdown(request.headers.get('accept'))) {
      const markdown = await getWebsiteHomepage(origin, 'markdown')
      if (markdown.ok) {
        if (markdown.refreshFailure)
          warnStale({ format: 'markdown', reason: markdown.refreshFailure })
        return new Response(markdown.body, {
          headers: {
            ...HOMEPAGE_HEADERS,
            'Content-Type': 'text/markdown; charset=utf-8',
            Link: `<${SIM_SITE_URL}/>; rel="canonical"`,
            ...(markdown.robotsTag ? { 'X-Robots-Tag': markdown.robotsTag } : {}),
          },
        })
      }
      /** The HTML page is the same homepage, so a missing Markdown copy falls back to it. */
      warnMarkdownUnavailable({ reason: markdown.reason })
    }

    const homepage = await getWebsiteHomepage(origin, 'html')
    if (!homepage.ok) {
      warnUnavailable({ reason: homepage.reason })
      return new Response(FALLBACK_HTML, {
        status: 503,
        headers: {
          ...HOMEPAGE_HEADERS,
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': FALLBACK_POLICY,
          'Retry-After': '60',
          'X-Robots-Tag': 'noindex',
        },
      })
    }
    if (homepage.refreshFailure) warnStale({ format: 'html', reason: homepage.refreshFailure })

    return new Response(homepage.body, {
      headers: {
        ...HOMEPAGE_HEADERS,
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': homepage.contentSecurityPolicy ?? FALLBACK_POLICY,
        ...(homepage.robotsTag ? { 'X-Robots-Tag': homepage.robotsTag } : {}),
      },
    })
  },
  { degradedStatuses: [503] }
)
