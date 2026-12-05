import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import integrationsJson from '@sim/deployment-config/integrations.json'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { SIM_DOCS_URL } from '@sim/utils/site'
import { MODEL_PROVIDERS_WITH_MODELS } from '@/lib/model-catalog/catalog'
import { MODEL_COMPARISONS } from '@/lib/model-catalog/comparisons'

/**
 * Crawls a running platform the way a search or AI crawler does, now that the public website is
 * its own service (`simstudioai/site`): plain GETs, no JavaScript, reading status codes and
 * redirect targets. On Sim Cloud the load balancer sends the website's paths to that service, so
 * the platform keeps only what it must answer: `/` (sign-in here, as CI runs self-hosted),
 * robots.txt for self-hosted deployments, the icons, newsletter artwork, the IndexNow key, the
 * short links, the demo request endpoint, and the old model and integration pages, which redirect to the docs.
 * Website pages are not served here. CI points it at the production build (`next start`).
 *
 * Requires PUBLIC_ROUTES_E2E_BASE_URL and PUBLIC_ROUTES_E2E_REPORT_PATH.
 */
const logger = createLogger('PublicRoutesE2E')

function requiredEnvironment(name: string): string {
  const value = process.env[name]
  assert(value, `${name} must be explicitly provided`)
  return value
}

const baseUrl = new URL(requiredEnvironment('PUBLIC_ROUTES_E2E_BASE_URL'))
const reportPath = resolve(requiredEnvironment('PUBLIC_ROUTES_E2E_REPORT_PATH'))
assert.equal(baseUrl.pathname, '/', 'The base URL must be an origin without a path')

const checks: { name: string; status: 'passed' | 'failed'; durationMs: number; error?: string }[] =
  []
const responses: { path: string; status: number; location?: string }[] = []
const startedAt = new Date().toISOString()

async function check(name: string, run: () => Promise<void>) {
  const started = performance.now()
  try {
    await run()
    checks.push({ name, status: 'passed', durationMs: Math.round(performance.now() - started) })
    logger.info(`PASS ${name}`)
  } catch (error) {
    checks.push({
      name,
      status: 'failed',
      durationMs: Math.round(performance.now() - started),
      error: getErrorMessage(error),
    })
    logger.error(`FAIL ${name}`, { error: getErrorMessage(error) })
  }
}

async function get(
  path: string
): Promise<{ status: number; location: string | null; body: string; headers: Headers }> {
  const response = await fetch(new URL(path, baseUrl), {
    redirect: 'manual',
    headers: { 'User-Agent': 'Mozilla/5.0 (compatible; SimPublicRoutesE2E/1.0)' },
    signal: AbortSignal.timeout(30_000),
  })
  const body = await response.text()
  const location = response.headers.get('location')
  responses.push({ path, status: response.status, ...(location ? { location } : {}) })
  return { status: response.status, location, body, headers: response.headers }
}

/** Requests each path and describes every one that did not permanently redirect as expected. */
async function permanentRedirectFailures(expected: Array<[string, string]>): Promise<string[]> {
  const failures: string[] = []
  for (const [path, destination] of expected) {
    const { status, location } = await get(path)
    if (status !== 308 || location !== destination) failures.push(`${path} → ${status} ${location}`)
  }
  return failures
}

async function run() {
  await check('a self-hosted / goes to sign-in, uncached, with or without ?home', async () => {
    for (const path of ['/', '/?home']) {
      const { status, location, headers } = await get(path)
      assert.equal(status, 307, path)
      assert.equal(location && new URL(location, baseUrl).pathname, '/login', path)
      assert.equal(headers.get('cache-control'), 'private, no-store', path)
    }
  })

  await check('the icons the website links are served by the platform', async () => {
    for (const path of ['/favicon.ico', '/apple-touch-icon.png']) {
      const { status, headers } = await get(path)
      assert.equal(status, 200, path)
      assert.match(headers.get('content-type') ?? '', /^image\//, path)
    }
  })

  await check('robots.txt allows crawling except the API and lists no sitemap', async () => {
    const { status, body } = await get('/robots.txt')
    assert.equal(status, 200)
    assert.match(body, /^Allow: \/$/m)
    assert.match(body, /^Disallow: \/api\/$/m)
    assert.doesNotMatch(body, /^Sitemap:/im)
  })

  await check(
    'artwork that delivered newsletters load is still served, cached immutably',
    async () => {
      const { status, headers } = await get('/landing/hero-artwork/painting-1200-04e474a8546d.webp')
      assert.equal(status, 200)
      assert.match(headers.get('cache-control') ?? '', /immutable/)
    }
  )

  await check('the IndexNow key the website pings with is served at the root', async () => {
    const key = 'e300fec30f4d245dc5ad832693bbc144'
    const { status, body } = await get(`/${key}.txt`)
    assert.equal(status, 200)
    assert.equal(body.trim(), key)
  })

  await check('model pages redirect permanently to the docs in one hop', async () => {
    const [comparison] = MODEL_COMPARISONS
    const anthropic = MODEL_PROVIDERS_WITH_MODELS.find((provider) => provider.id === 'anthropic')
    const model = anthropic?.models[0]
    assert(comparison && model, 'The model catalog has no comparison or Anthropic model')
    const paths: Array<[string, string]> = [
      ['/models', '/models'],
      ['/models/anthropic', '/models/anthropic'],
      [model.href, model.href],
      [comparison.href, comparison.href],
      ['/models/context-windows', '/models/context-windows'],
      ['/models/pricing-calculator', '/models/pricing'],
      ['/models/token-counter', '/models/tokens'],
      ['/models/compare/gpt-5-vs-claude-sonnet-4-5', '/models/compare/gpt-5-vs-claude-sonnet-4-6'],
    ]
    const failures = await permanentRedirectFailures(
      paths.map(([path, destination]) => [path, `${SIM_DOCS_URL}${destination}`])
    )
    assert.deepEqual(failures, [])
  })

  await check('every integration page redirects permanently to its docs page', async () => {
    const failures = await permanentRedirectFailures(
      integrationsJson.integrations.map((integration): [string, string] => [
        `/integrations/${integration.slug}`,
        integration.docsUrl.replace(/\/$/, ''),
      ])
    )
    assert.deepEqual(failures, [])
  })

  await check('docs, retired and unknown integration slugs redirect to the docs', async () => {
    const docsUrl = (slug: string) =>
      integrationsJson.integrations.find((integration) => integration.slug === slug)?.docsUrl
    const azure = docsUrl('azure-ad')
    const incident = docsUrl('incident-io')
    assert(azure && incident, 'The catalog has no Azure AD or incident.io integration')
    const failures = await permanentRedirectFailures([
      [`/integrations/${new URL(azure).pathname.split('/').pop()}`, azure],
      ['/integrations/incidentio', incident],
      ['/integrations', `${SIM_DOCS_URL}/integrations`],
      ['/integrations/not-a-real-integration', `${SIM_DOCS_URL}/integrations`],
    ])
    assert.deepEqual(failures, [])
  })

  await check('short links still redirect from the platform', async () => {
    const failures: string[] = []
    for (const path of ['/discord', '/slack', '/x', '/linkedin', '/github', '/team', '/trust']) {
      const { status, location } = await get(path)
      if (status !== 307 || !location?.startsWith('https://')) {
        failures.push(`${path} → ${status} ${location}`)
      }
    }
    assert.deepEqual(failures, [])
  })

  await check('the demo request endpoint the website posts to is still served', async () => {
    const { status } = await get('/api/demo-requests')
    assert.equal(status, 405, 'GET must reach the route and be refused, not miss it')
  })

  await check('pages and documents the website owns are not served by the platform', async () => {
    const failures: string[] = []
    for (const path of [
      '/pricing',
      '/blog',
      '/library',
      '/changelog',
      '/comparisons/n8n',
      '/sitemap.xml',
      '/llms.txt',
      '/llms-full.txt',
      '/changelog.xml',
    ]) {
      const { status } = await get(path)
      if (status !== 404) failures.push(`${path} → ${status}`)
    }
    assert.deepEqual(failures, [])
  })
}

try {
  await run()
} finally {
  await mkdir(dirname(reportPath), { recursive: true })
  await writeFile(
    reportPath,
    JSON.stringify(
      {
        startedAt,
        completedAt: new Date().toISOString(),
        baseUrl: baseUrl.origin,
        checks,
        responses,
      },
      null,
      2
    )
  )
}
const failures = checks.filter((result) => result.status === 'failed')
logger.info('Public route checks complete', {
  passed: checks.length - failures.length,
  failed: failures.length,
  reportPath,
})
if (failures.length) process.exitCode = 1
