import { createLogger } from '@sim/logger'
import { env } from '@/lib/core/config/env'
import { isHosted } from '@/lib/core/config/env-flags'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import {
  encodedBody,
  getWebsiteDocument,
  negotiateContentCoding,
  WEBSITE_DOCUMENT_SECURITY_HEADERS,
} from '@/lib/website/documents'
import { throttledWarning } from '@/lib/website/warnings'

export const dynamic = 'force-dynamic'

const logger = createLogger('WebsiteNotFound')

const NOT_FOUND_HEADERS = {
  'Cache-Control': 'private, no-store',
  Vary: 'Accept-Encoding',
  'X-Robots-Tag': 'noindex',
  ...WEBSITE_DOCUMENT_SECURITY_HEADERS,
} as const

const MINIMAL_NOT_FOUND_HTML =
  '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Page not found | Sim</title><h1>Page not found</h1><p><a href="/">Back to Sim</a></p></html>'

const warnUnavailable = throttledWarning(logger, 'Website 404 page unavailable')
const warnStale = throttledWarning(logger, 'Serving a stale website 404 page')

/**
 * Sim Cloud's answer for a path no page, route or file matched, reached through the fallback
 * rewrite in `next.config.ts`: the public website's 404 page, fetched privately from
 * `LANDING_INTERNAL_ORIGIN` and cached like the homepage, with status 404. Without a website to
 * ask (self-hosted, or the origin unset) or a copy to serve, a minimal 404 page.
 */
export const GET = withRouteHandler(
  async (request) => {
    const origin = isHosted ? env.LANDING_INTERNAL_ORIGIN : undefined
    const page = origin ? await getWebsiteDocument(origin, 'not-found') : null
    if (!page?.ok) {
      if (page) warnUnavailable({ reason: page.reason })
      return new Response(MINIMAL_NOT_FOUND_HTML, {
        status: 404,
        headers: { ...NOT_FOUND_HEADERS, 'Content-Type': 'text/html; charset=utf-8' },
      })
    }
    if (page.refreshFailure) warnStale({ reason: page.refreshFailure })
    const coding = negotiateContentCoding(request.headers.get('accept-encoding'))
    const { body, headers } = encodedBody(page, coding)
    return new Response(body, {
      status: 404,
      headers: {
        ...NOT_FOUND_HEADERS,
        ...headers,
        'Content-Type': 'text/html; charset=utf-8',
        ...(page.contentSecurityPolicy
          ? { 'Content-Security-Policy': page.contentSecurityPolicy }
          : {}),
      },
    })
  },
  { expectedStatuses: [404] }
)

/**
 * The fallback rewrite applies to every method, and a missing page is missing for all of them.
 * Without these exports Next would answer the others itself: 405, and 204 for `OPTIONS`. `HEAD`
 * is left to Next, which answers it from `GET` without a body.
 */
export const POST = GET
export const PUT = GET
export const PATCH = GET
export const DELETE = GET
export const OPTIONS = GET
