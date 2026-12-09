import { createLogger } from '@sim/logger'
import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { isPathOrDescendant } from '@/lib/navigation/paths'
import { fetchWebsitePage, type WebsitePageFailure } from '@/lib/website/fallback'
import { throttledWarning } from '@/lib/website/warnings'

export const dynamic = 'force-dynamic'

const logger = createLogger('WebsiteFallback')

/** This route's own path, the destination of the fallback rewrite in `next.config.ts`. */
const WEBSITE_FALLBACK_PATH = '/website-fallback'

const NOT_FOUND_HTML =
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page not found | Sim</title><h1>Page not found</h1><p><a href="/">Go to Sim</a></p></html>'

/** Failures that say nothing about the website's health. */
const UNLOGGED_FAILURES = new Set<WebsitePageFailure>(['too_long', 'held'])

const warnUnavailable = throttledWarning(logger, 'Website page unavailable')

/**
 * The answer when the website's own cannot be served. Next already rendered no page for this
 * path, and a route handler cannot render the platform's not-found page, so it is a minimal one.
 */
function notFoundPage(): Response {
  return new Response(NOT_FOUND_HTML, {
    status: 404,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'private, no-store',
      'X-Robots-Tag': 'noindex',
    },
  })
}

/**
 * A Sim Cloud path no page, route or file matched, reached through the fallback rewrite in
 * `next.config.ts`: answered with the public website's response for
 * the same path and query, so a mistyped website address gets the website's 404 page or its
 * redirect rather than the platform's not-found page. Next hands a rewritten route the visitor's
 * original URL, so `request.nextUrl` is the address they asked for; a request for this route's
 * own path is a direct hit, never a rewrite, and is answered as a missing page so the website's
 * pages have no second address. Without a website to ask (self-hosted, or the origin unset), or
 * when it cannot answer, the visitor gets a minimal 404 page.
 */
export const GET = withRouteHandler(
  async (request) => {
    const { pathname, search } = request.nextUrl
    const origin = isHosted ? env.LANDING_INTERNAL_ORIGIN : undefined
    if (!origin || isPathOrDescendant(pathname, WEBSITE_FALLBACK_PATH)) return notFoundPage()

    const page = await fetchWebsitePage(origin, pathname, search)
    if (!page.ok) {
      if (!UNLOGGED_FAILURES.has(page.reason)) warnUnavailable({ reason: page.reason })
      return notFoundPage()
    }
    return new Response(page.body, { status: page.status, headers: page.headers })
  },
  { expectedStatuses: [404, 410] }
)

/** The website takes only reads; any other method on a missing path is a missing page. */
const notFound = withRouteHandler(async () => notFoundPage(), { expectedStatuses: [404] })

export const POST = notFound
export const PUT = notFound
export const PATCH = notFound
export const DELETE = notFound
export const OPTIONS = notFound
