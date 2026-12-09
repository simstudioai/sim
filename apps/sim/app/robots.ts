import type { MetadataRoute } from 'next'

/**
 * Only `/api/` is blocked from crawling. App and utility surfaces stay
 * crawlable so search engines can see the `X-Robots-Tag: noindex` the proxy
 * sends on them (a disallowed URL can still be indexed from external links),
 * and `/_next/` stays crawlable so pages render with their scripts, styles,
 * and images.
 *
 * On Sim Cloud the load balancer answers `/robots.txt` from the public website,
 * which lists its sitemap; this serves self-hosted deployments and hosts the
 * website does not answer for, which have no sitemap to list.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: { userAgent: '*', allow: '/', disallow: ['/api/'] },
  }
}
