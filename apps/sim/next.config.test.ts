import { existsSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import nextConfig from '@/next.config'

describe('integration redirects', () => {
  it('sends every former integration page to a docs page that exists', async () => {
    const { INTEGRATION_DOCS_PATHS } = await import('@sim/deployment-config/integration-docs')
    const docsContent = path.resolve(process.cwd(), '../docs/content/docs')
    const missing = [...INTEGRATION_DOCS_PATHS].filter(
      ([, docsPath]) => !existsSync(path.join(docsContent, `${docsPath}.mdx`))
    )
    expect(INTEGRATION_DOCS_PATHS.size).toBeGreaterThan(250)
    expect(missing).toEqual([])
  })

  it('redirects each catalog slug, and the hyphenated Google Maps address, to its docs page', async () => {
    const redirects = await nextConfig.redirects?.()
    const destination = (source: string) =>
      redirects?.find((redirect) => redirect.source === source)?.destination
    expect(destination('/integrations/google-maps')).toBe(
      'https://docs.sim.ai/integrations/google_maps'
    )
    expect(destination('/integrations/github')).toBe('https://docs.sim.ai/integrations/github')
  })
})

describe('content security policy header', () => {
  /**
   * Next drops a route's own header when a rule here already set it, so a rule may cover only an
   * API route that sets none.
   */
  it.each([
    ['/api/workflows/w/executions/e/files/f', false],
    ['/api/health', true],
    ['/api/auth/webhook/stripe', true],
    ['/api/healthy', false],
    ['/privacy', true],
    ['/apiary', true],
  ])('%s: set by the config is %s', async (pathname, expected) => {
    const { getPathMatch } = await import('next/dist/shared/lib/router/utils/path-match')
    const rules = (await nextConfig.headers?.()) ?? []
    const covered = rules.some(
      (rule) =>
        rule.headers.some(({ key }) => key.toLowerCase() === 'content-security-policy') &&
        getPathMatch(rule.source)(pathname) !== false
    )
    expect(covered).toBe(expected)
  })
})

describe('website not-found fallback', () => {
  /** The fallback rule as Next applies it: its own path matcher and its own `has` check. */
  async function fallsBackToWebsite(pathname: string, host = 'www.sim.ai') {
    const { getPathMatch } = await import('next/dist/shared/lib/router/utils/path-match')
    const { matchHas } = await import('next/dist/shared/lib/router/utils/prepare-destination')
    const rewrites = await nextConfig.rewrites?.()
    const rule = Array.isArray(rewrites) ? undefined : rewrites?.fallback?.[0]
    if (!rule) throw new Error('missing fallback rewrite')
    const pathMatches = getPathMatch(rule.source)(pathname) !== false
    const hostMatches = matchHas({ headers: { host } } as never, {}, rule.has) !== false
    return pathMatches && hostMatches
  }

  it.each([
    '/compare',
    '/definitely-not-a-page',
    '/solutions-typo/x',
    '/apiary',
    '/homepage',
    '/offers',
  ])('sends a missing website-looking path to the website 404 page: %s', async (pathname) => {
    expect(await fallsBackToWebsite(pathname)).toBe(true)
  })

  it.each([
    '/api',
    '/api/nope',
    '/_next',
    '/_next/static/x.js',
    '/home',
    '/workspace/w/x',
    '/o',
    '/o/org/x',
  ])(
    "keeps the platform's not-found page for API, build and signed-in app paths: %s",
    async (pathname) => {
      expect(await fallsBackToWebsite(pathname)).toBe(false)
    }
  )

  it.each([
    ['www.sim.ai', true],
    ['www.staging.sim.ai:443', true],
    ['sim.ai', true],
    ['sim.example.com', false],
    ['notsim.ai', false],
    ['sim.ai.example.com', false],
  ])('applies only on Sim Cloud hosts: %s', async (host, expected) => {
    expect(await fallsBackToWebsite('/definitely-not-a-page', host)).toBe(expected)
  })
})
