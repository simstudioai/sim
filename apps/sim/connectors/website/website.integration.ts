/**
 * The website connector against real HTTP servers through the SSRF-guarded fetch: sitemap index
 * discovery (including a gzipped child), robots.txt, scope rules, configured headers, redirects that
 * leave the site, the listing cap, and page extraction.
 */
import type { LookupAddress, LookupAllOptions } from 'node:dns'
import dns from 'node:dns/promises'
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { websiteConnector } from '@/connectors/website/website'

const KEY = 'synthetic-site-key'
let site = ''
let foreign = ''
let foreignRequests: IncomingMessage[] = []
let robotsStatus = 200
let missingChild = false
let missingIndex = false
let truncatedPages = false
let staleDeclared = false
let manyChildren = false
let robotsElsewhere = false
let robotsOversized = false
let robotsHang = false
let robotsHeldOpen = false
let robotsToWww = false
let hung: ServerResponse[] = []
let wwwRequests: IncomingMessage[] = []
let undeclared: 'html' | 'text' | undefined
let crawlDelay = ''
let lockedLink = false
let extraLinks = ''
let bareHome = false
let signInWall: 'off-host' | 'on-host' | false = false
let homeVisits = 0
let homeStallsAfterFirst = false
let homeForbiddenOnce = false
let flakyFailures = 0
const pageRequests: { path: string; at: number }[] = []
const sitemapRequests: number[] = []
let faqBody = '<p>Original answer.</p>'

/** More `<url>` entries than one sitemap may list, all disallowed, between two listed pages. */
const OVERFULL_ENTRIES = 50_000

function listen(server: Server, host: string): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://${host}:${(server.address() as AddressInfo).port}`)
    )
  )
}

let bomb: Buffer | undefined
/** A valid sitemap that stays small compressed but inflates past the 50 MB ceiling. */
function gzipBomb(): Buffer {
  bomb ??= gzipSync(
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"><url><loc>${site}/benefits</loc></url>${' '.repeat(51 * 1024 * 1024)}</urlset>`
  )
  return bomb
}

const page = (title: string, main: string, head = '') =>
  `<!doctype html><html><head><title>${title}</title>${head}</head><body><nav>Home Benefits FAQ</nav><main>${main}</main><footer>Copyright</footer></body></html>`

const siteServer = createServer((request, response) => {
  if (request.headers['x-api-key'] !== KEY) {
    response.writeHead(401).end()
    return
  }
  const send = (status: number, type: string, body: string | Buffer) =>
    response.writeHead(status, { 'Content-Type': type }).end(body)
  if (request.headers.host?.startsWith('www.')) wwwRequests.push(request)
  if (request.url === '//double')
    return send(200, 'text/html', page('Double', '<p>Double slash</p>'))
  const path = new URL(request.url ?? '/', site).pathname
  if (/^\/child-\d+\.xml$/.test(path)) return send(200, 'application/xml', '<urlset></urlset>')
  if (/\.(xml|gz)$/.test(path)) sitemapRequests.push(Date.now())
  else if (!path.endsWith('.txt')) pageRequests.push({ path, at: Date.now() })
  if (signInWall && path !== '/login' && !/\.(xml|gz|txt)$/.test(path)) {
    response
      .writeHead(302, { Location: signInWall === 'on-host' ? `${site}/login` : `${foreign}/login` })
      .end()
    return
  }
  if (path === '/' && homeForbiddenOnce) {
    homeForbiddenOnce = false
    return send(403, 'text/plain', 'forbidden')
  }
  if (path === '/old-new') {
    response.writeHead(301, { Location: '/new-old' }).end()
    return
  }
  if (path === '/new-old')
    return send(
      200,
      'text/html',
      page('New', '<p>New home of the page</p>', `<link rel="canonical" href="${site}/old-new">`)
    )
  if (path === '/q-page')
    return send(200, 'text/html', page('Q', '<p>Q</p><a href="/canon2">C</a>'))
  if (path === '/print2')
    return send(
      200,
      'text/html',
      page('Print2', '<p>Print</p>', `<link rel="canonical" href="${site}/canon2">`)
    )
  if (path === '/canon2')
    return send(200, 'text/html', page('Canon2', '<p>Canon</p><a href="/deep-leaf">Leaf</a>'))
  if (path === '/deep-leaf') return send(200, 'text/html', page('Leaf', '<p>Leaf</p>'))
  if (/^\/link-[abc]$/.test(path))
    return send(
      200,
      'text/html',
      page(
        'Link',
        `<p>Link ${path}</p>`,
        path === '/link-c'
          ? ''
          : `<link rel="canonical" href="${site}/link-${path.endsWith('a') ? 'b' : 'c'}">`
      )
    )
  if (path === '/' && homeStallsAfterFirst && homeVisits++ > 0) {
    hung.push(response)
    return
  }
  if (/^\/cycle-[ab]$/.test(path))
    return send(
      200,
      'text/html',
      page(
        'Cycle',
        `<p>Cycle ${path}</p>`,
        `<link rel="canonical" href="${site}/cycle-${path.endsWith('a') ? 'b' : 'a'}">`
      )
    )
  if (/^\/long-\d+-x+$/.test(path)) return send(200, 'text/html', page('Long', '<p>Long path</p>'))
  if (/^\/big-\d+$/.test(path))
    return send(200, 'text/html', page('Big', `<p>${'word '.repeat(80_000)}${path}</p>`))
  if (/^\/many-\d+$/.test(path)) return send(200, 'text/html', page('Many', `<p>Page ${path}</p>`))
  if (/^\/quiet-\d+$/.test(path))
    return send(
      200,
      'text/html',
      page('Quiet', '<p>Draft</p>', '<meta name="robots" content="noindex">')
    )
  switch (path) {
    case '/':
      return send(
        200,
        'text/html',
        bareHome
          ? `<html><head><title>Home</title>${homeStallsAfterFirst ? '<meta name="robots" content="noindex">' : ''}</head><body><main><p>Welcome.</p>${extraLinks}</main></body></html>`
          : `<html><head><title>Home</title></head><body><nav><a href="/benefits">Benefits</a><a href="faq">FAQ</a><a href="/private/salaries">Pay</a><a href="${foreign}/elsewhere">Partner</a><a rel="nofollow" href="/secret">Secret</a></nav><main><p>Welcome.</p><a href="/hidden">Hidden</a><a href="/benefits#plans">Plans</a>${lockedLink ? '<a href="/locked">Locked</a>' : ''}${extraLinks}</main></body></html>`
      )
    case '/corrupt.xml.gz':
      return send(200, 'application/gzip', Buffer.from([0x1f, 0x8b, 0x08, 0x00, 0x01, 0x02]))
    case '/bomb.xml.gz':
      return send(200, 'application/gzip', gzipBomb())
    case '/print-only':
      return send(
        200,
        'text/html',
        page('Print', '<p>Printable copy</p>', `<link rel="canonical" href="${site}/canon-target">`)
      )
    case '/canon-target':
      return send(200, 'text/html', page('Canonical', '<p>Canonical text</p>'))
    case '/print-faq':
      return send(
        200,
        'text/html',
        page('FAQ', '<p>Printable answers</p>', `<link rel="canonical" href="${site}/faq">`)
      )
    case '/old-faq':
      response.writeHead(301, { Location: '/faq' }).end()
      return
    case '/old-guide':
      response.writeHead(301, { Location: '/guide/' }).end()
      return
    case '/guide':
      response.writeHead(301, { Location: '/guide/' }).end()
      return
    case '/guide/':
      return send(200, 'text/html', page('Guide', '<p>Guide home</p><a href="intro">Intro</a>'))
    case '/guide/intro':
      return send(200, 'text/html', page('Intro', '<p>Start here</p>'))
    case '/based':
      return send(
        200,
        'text/html',
        page('Based', '<p>Docs index</p><a href="setup">Setup</a>', '<base href="/docs/">')
      )
    case '/docs/setup':
      return send(200, 'text/html', page('Setup', '<p>Install steps</p>'))
    case '/locked':
      return send(403, 'text/plain', 'forbidden')
    case '/secret':
      return send(200, 'text/html', page('Secret', '<p>Not followed</p>'))
    case '/deep':
      return send(200, 'text/html', page('Deep', '<p>Two links away</p><a href="/deeper">More</a>'))
    case '/deeper':
      return send(200, 'text/html', page('Deeper', '<p>Too far</p>'))
    case '/robots.txt':
      if (robotsHang) {
        hung.push(response)
        return
      }
      if (robotsToWww && !request.headers.host?.startsWith('www.')) {
        response
          .writeHead(301, { Location: `http://www.localhost:${new URL(site).port}/robots.txt` })
          .end()
        return
      }
      if (robotsHeldOpen) {
        // Exactly the 500 KiB robots.txt limit, then the connection stays open.
        const rules = `User-agent: *\nDisallow: /private\nSitemap: ${site}/sitemap-index.xml\n`
        response.writeHead(200, { 'Content-Type': 'text/plain' })
        response.write(`${rules}${'#'.repeat(500 * 1024 - rules.length - 1)}\n`)
        hung.push(response)
        return
      }
      if (robotsElsewhere) {
        response.writeHead(301, { Location: `${foreign}/robots.txt` }).end()
        return
      }
      if (robotsStatus !== 200) return send(robotsStatus, 'text/plain', 'error')
      return send(
        200,
        'text/plain',
        robotsOversized
          ? // Lines end in a bare CR, which robots.txt allows, so the cut must find one.
            `User-agent: *\rDisallow: /private\rSitemap: ${site}/sitemap-index.xml\r${'#'.repeat(600 * 1024)}\rDisallow: /benefits\r`
          : `User-agent: *\nDisallow: /private\n${crawlDelay ? `Crawl-delay: ${crawlDelay}\n` : ''}${undeclared ? '' : `Sitemap: ${site}/sitemap-index.xml\n`}${staleDeclared ? `Sitemap: ${site}/stale.xml\n` : ''}`
      )
    case '/sitemap.xml':
      if (undeclared === 'html') return send(200, 'text/html', page('Not found', '<p>Nothing</p>'))
      if (undeclared === 'text') return send(200, 'text/plain', 'maintenance')
      return send(404, 'text/plain', '')
    case '/sitemap-index.xml':
      if (missingIndex) return send(404, 'text/plain', '')
      return send(
        200,
        'application/xml',
        `<?xml version="1.0"?><sitemapindex><sitemap><loc>${site}/pages.xml</loc></sitemap><sitemap><loc>${site}/more.xml.gz</loc></sitemap><sitemap><loc>${foreign}/elsewhere.xml</loc></sitemap>${manyChildren ? Array.from({ length: 25 }, (_, index) => `<sitemap><loc>${site}/child-${index}.xml</loc></sitemap>`).join('') : ''}</sitemapindex>`
      )
    case '/overfull.xml':
      return send(
        200,
        'application/xml',
        `<urlset><url><loc>${site}/benefits</loc></url>${`<url><loc>${site}/private/x</loc></url>`.repeat(OVERFULL_ENTRIES)}<url><loc>${site}/faq</loc></url></urlset>`
      )
    case '/cut-off.xml':
      return send(
        200,
        'application/xml',
        `<urlset><url><loc>${site}/benefits</loc></url><url><loc>${site}/faq</loc></url><url><loc>${site}/gone</loc></url><url><loc>${site}/hid`
      )
    case '/pages.xml': {
      const body = `<urlset xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">${[
        `<url><loc>${site}/benefits</loc><image:image><image:loc>${site}/plans.png</image:loc></image:image><lastmod>2026-11-01</lastmod></url>`,
        `<url><loc>${site}/private/salaries</loc></url>`,
        `<url><loc>${foreign}/off-site</loc></url>`,
        `<url><loc>${site}/benefits.pdf</loc></url>`,
        `<url><loc>${site}/moved</loc></url>`,
        `<url><loc>${site}/gone</loc></url>`,
        `<url><loc>${site}/hidden</loc><lastmod>2026-02-30</lastmod></url>`,
        `<url><loc>${site}/huge</loc></url>`,
        `<url><loc>${site}/renamed</loc></url>`,
      ].join('')}</urlset>`
      return send(200, 'application/xml', truncatedPages ? body.slice(0, body.length / 2) : body)
    }
    case '/more.xml.gz':
      if (missingChild) return send(404, 'text/plain', '')
      return send(
        200,
        'application/gzip',
        gzipSync(
          `<?xml version="1.0"?><sm:urlset xmlns:sm="http://www.sitemaps.org/schemas/sitemap/0.9"><sm:url><sm:loc><![CDATA[${site}/faq]]></sm:loc></sm:url></sm:urlset>`
        )
      )
    case '/benefits':
    case '/benefits/':
      return send(
        200,
        'text/html; charset=utf-8',
        page('Benefits', '<h1>Medical plans</h1><ul><li>Plan A</li><li>Plan B</li></ul>')
      )
    case '/latin':
      return send(
        200,
        'text/html; charset=iso-8859-1',
        Buffer.from(page('Café', '<p>Crème brûlée</p>'), 'latin1')
      )
    case '/tagged':
      response
        .writeHead(200, {
          'Content-Type': 'text/html',
          'X-Robots-Tag': 'otherbot: none, simbot: noindex',
        })
        .end(page('Tagged', '<p>Internal</p>'))
      return
    case '/header-nofollow':
      response
        .writeHead(200, { 'Content-Type': 'text/html', 'X-Robots-Tag': 'simbot: nofollow' })
        .end(page('Header nofollow', '<p>Listed</p><a href="/unfollowed">Unfollowed</a>'))
      return
    case '/image-policy':
      return send(
        200,
        'text/html',
        page(
          'Image policy',
          '<p>Followed</p><a href="/followed">Followed</a>',
          '<meta name="robots" content="max-image-preview:none">'
        )
      )
    case '/chain':
    case '/chain/next':
      return send(
        200,
        'text/html',
        page(
          'Chain',
          `<p>Draft</p><a href="${path}/next">Next</a>`,
          '<meta name="robots" content="noindex">'
        )
      )
    case '/chain/next/next':
      return send(200, 'text/html', page('End', '<p>Published</p>'))
    case '/flaky':
      if (flakyFailures-- > 0) return send(503, 'text/plain', 'busy')
      return send(200, 'text/html', page('Flaky', '<p>Back</p>'))
    case '/stall':
      hung.push(response)
      return
    case '/other-bot':
      response
        .writeHead(200, { 'Content-Type': 'text/html', 'X-Robots-Tag': 'otherbot: noindex' })
        .end(page('Other bot', '<p>Public</p>'))
      return
    case '/apex-hop':
      response
        .writeHead(301, { Location: `http://www.localhost:${new URL(site).port}/benefits` })
        .end()
      return
    case '/faq':
      return send(
        200,
        'text/html',
        `<html><head><title>FAQ</title></head><body><header><nav>Home</nav></header>${faqBody}<footer>Copyright</footer></body></html>`
      )
    case '/hidden':
      return send(
        200,
        'text/html',
        page(
          'Hidden',
          '<p>Draft</p><a href="/deep">Deep</a>',
          '<meta name="robots" content="noindex">'
        )
      )
    case '/dense':
      return send(200, 'text/html', page('Dense', `<p>${'<'.repeat(1_000_001)}</p>`))
    case '/huge':
      return send(200, 'text/html', page('Huge', `<p>${'x'.repeat(3 * 1024 * 1024)}</p>`))
    case '/renamed':
      response.writeHead(301, { Location: `${site}/private/salaries` }).end()
      return
    case '/moved':
      response.writeHead(302, { Location: `${foreign}/landing` }).end()
      return
    default:
      return send(404, 'text/plain', '')
  }
})

const foreignServer = createServer((request, response) => {
  foreignRequests.push(request)
  if (request.url === '/robots.txt')
    return response
      .writeHead(200, { 'Content-Type': 'text/plain' })
      .end(`User-agent: SimBot/1.0\nDisallow: /benefits\nSitemap: ${site}/sitemap-index.xml\n`)
  response.writeHead(200, { 'Content-Type': 'text/html' }).end(page('Elsewhere', '<p>Other</p>'))
})

const config = () => ({ siteUrl: site })

beforeAll(async () => {
  site = await listen(siteServer, '127.0.0.1')
  foreign = await listen(foreignServer, 'localhost')
})

afterAll(async () => {
  await Promise.all(
    [siteServer, foreignServer].map(
      (server) => new Promise((resolve) => server.close(() => resolve(undefined)))
    )
  )
})

beforeEach(() => {
  foreignRequests = []
  wwwRequests = []
  robotsStatus = 200
  missingChild = false
  missingIndex = false
  truncatedPages = false
  staleDeclared = false
  manyChildren = false
  robotsElsewhere = false
  robotsOversized = false
  robotsHang = false
  robotsHeldOpen = false
  robotsToWww = false
  for (const response of hung) response.destroy()
  hung = []
  undeclared = undefined
  faqBody = '<p>Original answer.</p>'
  crawlDelay = ''
  lockedLink = false
  extraLinks = ''
  bareHome = false
  signInWall = false
  homeVisits = 0
  homeStallsAfterFirst = false
  homeForbiddenOnce = false
  flakyFailures = 0
  pageRequests.length = 0
  sitemapRequests.length = 0
})

/** `www.localhost` stands in for a site's www host; it resolves where `localhost` does. */
function resolveWwwLocalhost() {
  const resolve: (hostname: string, options: LookupAllOptions) => Promise<LookupAddress[]> =
    dns.lookup.bind(dns)
  const stub = (hostname: string, options: LookupAllOptions) =>
    resolve(hostname === 'www.localhost' ? 'localhost' : hostname, options)
  return vi.spyOn(dns, 'lookup').mockImplementation(stub as typeof dns.lookup)
}

async function listAll(
  sourceConfig: Record<string, unknown>,
  syncContext: Record<string, unknown> = {},
  from?: string
) {
  const urls: string[] = []
  let cursor = from
  do {
    const page = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      sourceConfig,
      cursor,
      syncContext
    )
    // Pages a crawl withdraws come along to replace stored copies; only indexed pages are listed.
    for (const document of page.documents)
      if (!document.skippedReason) urls.push(document.externalId)
    cursor = page.nextCursor
  } while (cursor)
  return urls
}

describe('website connector over real HTTP', () => {
  it('lists the pages of a sitemap index and its gzipped child, within scope and robots.txt', async () => {
    const urls = await listAll(config())
    expect(urls.sort()).toEqual(
      [
        `${site}/benefits`,
        `${site}/faq`,
        `${site}/gone`,
        `${site}/hidden`,
        `${site}/huge`,
        `${site}/moved`,
        `${site}/renamed`,
      ].sort()
    )
    expect(foreignRequests).toHaveLength(0)
  })

  it('reads only an entry’s own location and a real calendar date from the sitemap', async () => {
    const listed = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      config(),
      undefined,
      {}
    )
    const hashes = new Map(
      listed.documents.map((document) => [document.externalId, document.contentHash])
    )
    expect(hashes.get(`${site}/benefits`)).toBe(`website:${site}/benefits:2026-11-01T00:00:00.000Z`)
    expect(hashes.get(`${site}/hidden`)).toBe(`website:${site}/hidden`)
    expect(hashes.has(`${site}/plans.png`)).toBe(false)
  })

  it('reads a page as its main region, under the same hash its sitemap date gave the listing', async () => {
    const context = {}
    const listed = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      config(),
      undefined,
      context
    )
    const stub = listed.documents.find((document) => document.externalId === `${site}/benefits`)
    const document = await websiteConnector.getDocument(
      `X-Api-Key: ${KEY}`,
      config(),
      `${site}/benefits`,
      context
    )
    expect(document?.title).toBe('Benefits')
    expect(document?.content).toContain('Medical plans')
    expect(document?.content).toContain('Plan B')
    expect(document?.content).not.toContain('Copyright')
    expect(document?.contentHash).toBe(stub?.contentHash)
  })

  it('changes an undated page’s hash only when its text changes', async () => {
    const read = () =>
      websiteConnector.getDocument(`X-Api-Key: ${KEY}`, config(), `${site}/faq`, {})
    const first = await read()
    expect(first?.content).toContain('Original answer.')
    expect(first?.content).not.toContain('Copyright')
    expect((await read())?.contentHash).toBe(first?.contentHash)
    faqBody = '<p>Updated answer.</p>'
    expect((await read())?.contentHash).not.toBe(first?.contentHash)
  })

  it('withdraws pages that are gone or ask not to be indexed, and never reads disallowed ones', async () => {
    const read = (path: string) =>
      websiteConnector.getDocument(`X-Api-Key: ${KEY}`, config(), `${site}${path}`, {})
    for (const path of ['/gone', '/hidden'])
      expect(await read(path)).toMatchObject({
        content: '',
        skippedReason: expect.any(String),
        skippedExistingDisposition: 'replace',
      })
    expect(await read('/private/salaries')).toBeNull()
  })

  it('withdraws a page that redirects off the site or out of scope, without following it', async () => {
    for (const path of ['/moved', '/renamed'])
      expect(
        await websiteConnector.getDocument(`X-Api-Key: ${KEY}`, config(), `${site}${path}`, {})
      ).toMatchObject({
        content: '',
        skippedReason: 'The page redirects outside this source',
        skippedExistingDisposition: 'replace',
      })
    expect(foreignRequests).toHaveLength(0)
  })

  it('crawls past a page that redirects out of scope without giving up reconciliation', async () => {
    extraLinks = '<a href="/moved">Partner</a><a href="/renamed">Renamed</a>'
    const context: Record<string, unknown> = {}
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' }, context)
    expect(pageRequests.map((request) => request.path)).toEqual(
      expect.arrayContaining(['/moved', '/renamed'])
    )
    expect(urls).toContain(`${site}/benefits`)
    expect(urls).not.toContain(`${site}/moved`)
    expect(context.reconciliationUnsafe).toBeUndefined()
    expect(foreignRequests).toHaveLength(0)
  })

  it('withdraws a page with more markup than the parser accepts instead of failing its read', async () => {
    const document = await websiteConnector.getDocument(
      `X-Api-Key: ${KEY}`,
      config(),
      `${site}/dense`,
      {}
    )
    expect(document).toMatchObject({ skippedReason: expect.stringContaining('too complex') })
  })

  it('records a page over the size limit as skipped instead of failing the sync', async () => {
    const document = await websiteConnector.getDocument(
      `X-Api-Key: ${KEY}`,
      config(),
      `${site}/huge`,
      {}
    )
    expect(document?.skippedReason).toContain('size limit')
    expect(document?.content).toBe('')
    expect(document?.skippedExistingDisposition).toBe('replace')
  })

  it('marks a listing cut by the page cap so absent pages are not reconciled away', async () => {
    const context: Record<string, unknown> = {}
    expect(await listAll({ ...config(), maxPages: '2' }, context)).toHaveLength(2)
    expect(context.listingCapped).toBe(true)
    const complete: Record<string, unknown> = {}
    await listAll({ ...config(), maxPages: '7' }, complete)
    expect(complete.listingCapped).toBeUndefined()
  })

  it('resumes a rebuilt listing after the last URL listed, without giving up reconciliation', async () => {
    const resumed = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      config(),
      `${site}/faq`,
      {}
    )
    expect(resumed.documents.map((document) => document.externalId)).toEqual(
      ['/gone', '/hidden', '/huge', '/moved', '/renamed'].map((path) => `${site}${path}`)
    )
    expect(resumed.reconciliationSafe).toBeUndefined()
  })

  it('reads an oversized sitemap only to its entry limit, and stops once the cap is met', async () => {
    const overfull: Record<string, unknown> = {}
    expect(await listAll({ ...config(), sitemapUrl: `${site}/overfull.xml` }, overfull)).toEqual([
      `${site}/benefits`,
    ])
    expect(overfull.listingCapped).toBe(true)
    const capped: Record<string, unknown> = {}
    expect(
      await listAll({ ...config(), sitemapUrl: `${site}/cut-off.xml`, maxPages: '2' }, capped)
    ).toHaveLength(2)
    expect(capped).toMatchObject({ listingCapped: true })
    expect(capped.reconciliationUnsafe).toBeUndefined()
  })

  it('skips a sitemap it cannot read and keeps the rest, without reconciling absent pages', async () => {
    const cases: [() => void, string[]][] = [
      [() => (missingChild = true), ['/faq']],
      [() => (truncatedPages = true), []],
      [() => (staleDeclared = true), []],
    ]
    for (const [arrange, absent] of cases) {
      missingChild = truncatedPages = staleDeclared = false
      arrange()
      const context: Record<string, unknown> = {}
      const urls = await listAll(config(), context)
      expect(urls).toContain(`${site}/benefits`)
      for (const path of absent) expect(urls).not.toContain(`${site}${path}`)
      expect(context.reconciliationUnsafe).toBe(true)
    }
  })

  it('caps how many child sitemaps an index fans out to', async () => {
    manyChildren = true
    const capped: Record<string, unknown> = {}
    expect(await listAll(config(), capped)).toContain(`${site}/faq`)
    expect(capped.listingCapped).toBe(true)
  })

  it('fails a sitemap sync when the only sitemap it could start from is unavailable', async () => {
    missingIndex = true
    await expect(listAll({ ...config(), discovery: 'sitemap' })).rejects.toThrow('unavailable')
  })

  it('crawls the site in auto mode when the sitemap robots.txt declares is missing, without reconciling', async () => {
    missingIndex = true
    const context: Record<string, unknown> = {}
    const urls = await listAll({ ...config(), maxDepth: '1' }, context)
    expect(urls).toContain(`${site}/benefits`)
    expect(context.reconciliationUnsafe).toBe(true)
  })

  it('treats an unavailable robots.txt as allowing everything, per RFC 9309', async () => {
    robotsStatus = 403
    expect(await listAll({ ...config(), sitemapUrl: `${site}/sitemap-index.xml` })).toContain(
      `${site}/private/salaries`
    )
  })

  it('never follows robots.txt off the site into a network only the configured site may reach', async () => {
    robotsElsewhere = true
    await expect(listAll(config())).rejects.toThrow('resolves to loopback')
    expect(foreignRequests).toHaveLength(0)
  })

  it('parses an oversized robots.txt up to 500 KiB instead of failing', async () => {
    robotsOversized = true
    const urls = await listAll(config())
    expect(urls).toContain(`${site}/benefits`)
    expect(urls).not.toContain(`${site}/private/salaries`)
  })

  it('stops reading robots.txt at its limit without waiting for the rest', async () => {
    robotsHeldOpen = true
    const urls = await listAll(config())
    expect(urls).toContain(`${site}/benefits`)
    expect(urls).not.toContain(`${site}/private/salaries`)
  })

  it('keeps the crawler headers and configured header across a www hop on the same site', async () => {
    const spy = resolveWwwLocalhost()
    try {
      const apex = `http://localhost:${new URL(site).port}`
      const document = await websiteConnector.getDocument(
        `X-Api-Key: ${KEY}`,
        { siteUrl: apex },
        `${apex}/apex-hop`,
        {}
      )
      expect(document?.content).toContain('Medical plans')
      expect(wwwRequests[0]?.headers['user-agent']).toBe('SimBot/1.0')
      expect(wwwRequests[0]?.headers['x-api-key']).toBe(KEY)
    } finally {
      spy.mockRestore()
    }
  })

  it('keeps the configured header when robots.txt redirects within the site', async () => {
    robotsToWww = true
    const spy = resolveWwwLocalhost()
    try {
      const apex = `http://localhost:${new URL(site).port}`
      expect(
        await websiteConnector.getDocument(
          `X-Api-Key: ${KEY}`,
          { siteUrl: apex },
          `${apex}/private/salaries`,
          {}
        )
      ).toBeNull()
      expect(wwwRequests.map((request) => request.headers['x-api-key'])).toEqual([KEY])
    } finally {
      spy.mockRestore()
    }
  })

  it('decodes a page in the charset it declares', async () => {
    const read = (path: string) =>
      websiteConnector.getDocument(`X-Api-Key: ${KEY}`, config(), `${site}${path}`, {})
    expect((await read('/latin'))?.content).toContain('Crème brûlée')
  })

  it('withdraws a page whose X-Robots-Tag tells this crawler not to index it', async () => {
    const read = (path: string) =>
      websiteConnector.getDocument(`X-Api-Key: ${KEY}`, config(), `${site}${path}`, {})
    expect(await read('/tagged')).toMatchObject({
      skippedReason: expect.stringContaining('not to be indexed'),
    })
    expect((await read('/other-bot'))?.content).toContain('Public')
  })

  it('gives validation an overall deadline a stalled site cannot hold past', async () => {
    robotsHang = true
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const spy = vi
      .spyOn(AbortSignal, 'timeout')
      // 20_000 is VALIDATE_DEADLINE_MS; every other deadline stays real.
      .mockImplementation((ms) => timeout(ms === 20_000 ? 200 : ms))
    try {
      expect(await websiteConnector.validateConfig(`X-Api-Key: ${KEY}`, config())).toEqual({
        valid: false,
        error: expect.stringContaining('did not answer'),
      })
    } finally {
      spy.mockRestore()
    }
  })

  it('skips a guessed sitemap location the site answers with a page, but not one that is invalid', async () => {
    undeclared = 'html'
    await expect(listAll({ ...config(), discovery: 'sitemap' })).rejects.toThrow('No pages found')
    undeclared = 'text'
    await expect(listAll({ ...config(), discovery: 'sitemap' })).rejects.toThrow(
      'not a valid sitemap'
    )
  })

  it('refuses the site without its configured header, and reports why on validation', async () => {
    await expect(websiteConnector.listDocuments('', config(), undefined, {})).rejects.toThrow('401')
    expect(await websiteConnector.validateConfig(`X-Api-Key: ${KEY}`, config())).toEqual({
      valid: true,
    })
    expect(
      await websiteConnector.validateConfig(`X-Api-Key: ${KEY}`, { ...config(), maxPages: '0.5' })
    ).toMatchObject({ valid: false })
  })

  it('crawls links breadth-first within scope, robots.txt, nofollow and depth, reading each page once', async () => {
    const context: Record<string, unknown> = {}
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '2' }, context)
    expect([...urls].sort()).toEqual([
      `${site}/`,
      `${site}/benefits`,
      `${site}/deep`,
      `${site}/faq`,
    ])
    expect(foreignRequests).toHaveLength(0)
    const paths = pageRequests.map((request) => request.path)
    expect(paths).not.toContain('/secret')
    expect(paths).not.toContain('/deeper')
    expect(paths.filter((path) => path === '/benefits')).toHaveLength(1)
    expect(paths).toContain('/hidden')
    expect(context.listingCapped).toBeUndefined()
    expect(context.reconciliationUnsafe).toBeUndefined()
  })

  it('lists crawled pages under the hash of their text, so unchanged pages are not read again', async () => {
    const context: Record<string, unknown> = {}
    const listed = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      { ...config(), discovery: 'links', maxDepth: '1' },
      undefined,
      context
    )
    const stub = listed.documents.find((document) => document.externalId === `${site}/faq`)
    const document = await websiteConnector.getDocument(
      `X-Api-Key: ${KEY}`,
      { ...config(), discovery: 'links' },
      `${site}/faq`,
      context
    )
    expect(stub?.contentHash).toEqual(expect.any(String))
    expect(stub?.contentHash).toBe(document?.contentHash)
  })

  it('falls back to following links when the site has no sitemap', async () => {
    undeclared = 'html'
    const urls = await listAll({ ...config(), maxDepth: '1' })
    expect(urls).toContain(`${site}/benefits`)
    expect(
      await websiteConnector.validateConfig(`X-Api-Key: ${KEY}`, {
        ...config(),
        discovery: 'links',
      })
    ).toEqual({ valid: true })
  })

  it('marks a crawl cut by the page cap so absent pages are not reconciled away', async () => {
    const context: Record<string, unknown> = {}
    expect(await listAll({ ...config(), discovery: 'links', maxPages: '2' }, context)).toHaveLength(
      2
    )
    expect(context.listingCapped).toBe(true)
  })

  it('keeps the pace robots.txt asks for between page requests, redirect hops and retries', async () => {
    crawlDelay = '0.2'
    flakyFailures = 1
    extraLinks = [
      '/old-faq',
      '/flaky',
      ...Array.from({ length: 10 }, (_, index) => `/many-${index}`),
    ]
      .map((href) => `<a href="${href}">Link</a>`)
      .join('')
    await listAll({ ...config(), discovery: 'links', maxDepth: '1' })
    const times = pageRequests.map((request) => request.at)
    expect(times.length).toBeGreaterThanOrEqual(4)
    for (let index = 1; index < times.length; index++)
      expect((times[index] ?? 0) - (times[index - 1] ?? 0)).toBeGreaterThanOrEqual(150)
  })

  it('fails a crawl whose starting page cannot be read rather than listing an empty site', async () => {
    await expect(listAll({ siteUrl: `${site}/gone`, discovery: 'links' })).rejects.toThrow(
      'No pages found'
    )
  })

  it('never lets a crawl that could not read a page reconcile pages away', async () => {
    lockedLink = true
    const context: Record<string, unknown> = {}
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' }, context)
    expect(urls).toContain(`${site}/benefits`)
    expect(urls).not.toContain(`${site}/locked`)
    expect(context.reconciliationUnsafe).toBe(true)
  })

  it('resolves a page’s relative links against its <base href>', async () => {
    extraLinks = '<a href="/based">Docs</a>'
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '2' })
    expect(urls).toContain(`${site}/docs/setup`)
  })

  it('leaves out a page too large or complex to read without giving up reconciliation', async () => {
    extraLinks = '<a href="/dense">Dense</a><a href="/huge">Huge</a>'
    const context: Record<string, unknown> = {}
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' }, context)
    expect(pageRequests.map((request) => request.path)).toEqual(
      expect.arrayContaining(['/dense', '/huge'])
    )
    expect(urls).toContain(`${site}/benefits`)
    expect(urls).not.toContain(`${site}/dense`)
    expect(urls).not.toContain(`${site}/huge`)
    expect(context.reconciliationUnsafe).toBeUndefined()
  })

  it('lists each page once under one URL, whatever variant a link or redirect names', async () => {
    extraLinks = ['/benefits/', '/benefits?utm_source=newsletter', '/print-faq', '/old-faq']
      .map((href) => `<a href="${href}">Variant</a>`)
      .join('')
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' })
    expect(urls.filter((url) => url.includes('/benefits'))).toEqual([`${site}/benefits`])
    expect(urls.filter((url) => /faq/.test(url))).toEqual([`${site}/faq`])
  })

  it('resumes a crawl from its cursor in a later run, reading each page once and keeping its text', async () => {
    extraLinks = Array.from({ length: 60 }, (_, index) => `<a href="/many-${index}">Page</a>`).join(
      ''
    )
    const sourceConfig = { ...config(), discovery: 'links', maxDepth: '1' }
    const first = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      sourceConfig,
      undefined,
      {}
    )
    expect(first.hasMore).toBe(true)
    expect(first.documents[0]).toMatchObject({
      contentDeferred: false,
      content: expect.any(String),
    })
    const resumed: Record<string, unknown> = {}
    const rest = await listAll(sourceConfig, resumed, first.nextCursor)
    const urls = [...first.documents.map((document) => document.externalId), ...rest]
    expect(new Set(urls).size).toBe(urls.length)
    expect(urls).toContain(`${site}/many-59`)
    const paths = pageRequests.map((request) => request.path)
    expect(paths.length).toBe(new Set(paths).size)
    expect(resumed.reconciliationUnsafe).toBeUndefined()
    expect(resumed.listingCapped).toBeUndefined()
  })

  it('crawls the site in auto mode when its only sitemap is a corrupt gzip, without reconciling', async () => {
    const context: Record<string, unknown> = {}
    const urls = await listAll(
      { ...config(), sitemapUrl: `${site}/corrupt.xml.gz`, maxDepth: '1' },
      context
    )
    expect(urls).toContain(`${site}/benefits`)
    expect(context.reconciliationUnsafe).toBe(true)
  })

  it('refuses a gzipped sitemap that inflates past its decompressed ceiling', async () => {
    await expect(
      listAll({ ...config(), sitemapUrl: `${site}/bomb.xml.gz`, discovery: 'sitemap' })
    ).rejects.toThrow('unavailable')
  })

  it('bounds a crawl slice by every page it returns, withdrawn ones included', async () => {
    extraLinks = Array.from(
      { length: 70 },
      (_, index) => `<a href="/quiet-${index}">Quiet</a>`
    ).join('')
    const first = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      { ...config(), discovery: 'links', maxDepth: '1' },
      undefined,
      {}
    )
    expect(first.hasMore).toBe(true)
    // Slices end between batches of four reads, so one may run up to three pages past 50.
    expect(first.documents.length).toBeLessThanOrEqual(53)
  })

  it('keeps stored pages when the whole site redirects to a sign-in wall', async () => {
    signInWall = 'off-host'
    await expect(
      websiteConnector.getDocument(`X-Api-Key: ${KEY}`, config(), `${site}/benefits`, {})
    ).rejects.toThrow('off its host')
    expect(foreignRequests).toHaveLength(0)
  })

  it('keeps stored pages when the wall is an excluded sign-in page on the same host', async () => {
    signInWall = 'on-host'
    await expect(
      websiteConnector.getDocument(
        `X-Api-Key: ${KEY}`,
        { ...config(), excludePaths: '/login' },
        `${site}/benefits`,
        {}
      )
    ).rejects.toThrow('outside the configured scope')
  })

  it('holds the site-wide redirect check to validation’s deadline', async () => {
    bareHome = true
    homeStallsAfterFirst = true
    extraLinks = '<a href="/moved">Moved</a>'
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const spy = vi
      .spyOn(AbortSignal, 'timeout')
      // 20_000 is VALIDATE_DEADLINE_MS; every other deadline stays real.
      .mockImplementation((ms) => timeout(ms === 20_000 ? 500 : ms))
    const started = Date.now()
    try {
      expect(
        await websiteConnector.validateConfig(`X-Api-Key: ${KEY}`, {
          ...config(),
          discovery: 'links',
        })
      ).toEqual({ valid: false, error: expect.stringContaining('did not answer') })
    } finally {
      spy.mockRestore()
    }
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('reads a canonical page named at the end of a short batch', async () => {
    bareHome = true
    extraLinks = ['/many-0', '/many-1', '/many-2', '/many-3', '/print-only']
      .map((href) => `<a href="${href}">Link</a>`)
      .join('')
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' })
    expect(urls).toContain(`${site}/canon-target`)
  })

  it('resolves a chain of canonical pages to its last page, whatever order it is read in', async () => {
    bareHome = true
    extraLinks = '<a href="/link-b">B</a><a href="/link-a">A</a>'
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' })
    expect(urls.filter((url) => /link-/.test(url))).toEqual([`${site}/link-c`])
  })

  it('never lists a page again in a later slice under a URL that redirects to it', async () => {
    bareHome = true
    extraLinks = [
      '/guide/',
      ...Array.from({ length: 60 }, (_, index) => `/many-${index}`),
      '/old-guide',
    ]
      .map((href) => `<a href="${href}">Link</a>`)
      .join('')
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' })
    expect(urls.filter((url) => url.includes('/guide'))).toEqual([`${site}/guide/`])
  })

  it('lists a page whose canonical URL redirects back to it', async () => {
    bareHome = true
    extraLinks = '<a href="/old-new">Old</a><a href="/new-old">New</a>'
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' })
    expect(urls.filter((url) => /old|new/.test(url))).toEqual([`${site}/new-old`])
  })

  it('reads a canonical page already queued deeper at the depth of the page naming it', async () => {
    bareHome = true
    extraLinks = '<a href="/q-page">Q</a><a href="/print2">Print</a>'
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '2' })
    expect(urls).toContain(`${site}/deep-leaf`)
  })

  it('lists a page under its own URL when the cap leaves no room for its canonical page', async () => {
    bareHome = true
    extraLinks = '<a href="/print-only">Print</a>'
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1', maxPages: '2' })
    expect(urls).toEqual([`${site}/`, `${site}/print-only`])
  })

  it('asks again whether the site redirects away after that check failed', async () => {
    const context: Record<string, unknown> = {}
    const read = () =>
      websiteConnector.getDocument(`X-Api-Key: ${KEY}`, config(), `${site}/moved`, context)
    homeForbiddenOnce = true
    await expect(read()).rejects.toThrow('status 403')
    expect(await read()).toMatchObject({ skippedReason: 'The page redirects outside this source' })
  })

  it('lists one page of a pair that name each other as canonical', async () => {
    bareHome = true
    extraLinks = '<a href="/cycle-a">Cycle</a>'
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' })
    expect(urls.filter((url) => /cycle-/.test(url))).toHaveLength(1)
  })

  it('resumes a page whose path starts with two slashes on the site’s own host', async () => {
    bareHome = true
    extraLinks = [...Array.from({ length: 60 }, (_, index) => `/many-${index}`), `${site}//double`]
      .map((href) => `<a href="${href}">Link</a>`)
      .join('')
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '1' })
    expect(urls).toContain(`${site}//double`)
  })

  it('reads a page named as canonical on its own, so its listing and later reads agree', async () => {
    extraLinks = '<a href="/print-only">Print</a>'
    const context: Record<string, unknown> = {}
    const listed = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      { ...config(), discovery: 'links', maxDepth: '1' },
      undefined,
      context
    )
    const ids = listed.documents.filter((document) => !document.skippedReason)
    expect(ids.map((document) => document.externalId)).not.toContain(`${site}/print-only`)
    const canonical = ids.find((document) => document.externalId === `${site}/canon-target`)
    expect(canonical?.content).toContain('Canonical text')
    const read = await websiteConnector.getDocument(
      `X-Api-Key: ${KEY}`,
      { ...config(), discovery: 'links' },
      `${site}/canon-target`,
      {}
    )
    expect(canonical?.contentHash).toBe(read?.contentHash)
  })

  it('lists pages past a slice’s text budget for the sync to read, under the same hash', async () => {
    extraLinks = Array.from({ length: 50 }, (_, index) => `<a href="/big-${index}">Big</a>`).join(
      ''
    )
    const listed = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      { ...config(), discovery: 'links', maxDepth: '1' },
      undefined,
      {}
    )
    const deferred = listed.documents.find((document) => document.contentDeferred)
    expect(deferred).toMatchObject({ content: '' })
    const read = await websiteConnector.getDocument(
      `X-Api-Key: ${KEY}`,
      { ...config(), discovery: 'links' },
      deferred?.externalId ?? '',
      {}
    )
    expect(read?.contentHash).toBe(deferred?.contentHash)
  })

  it('ends a crawl whose frontier outgrows its cursor as capped', async () => {
    extraLinks = Array.from(
      { length: 2900 },
      (_, index) => `<a href="/long-${index}-${'x'.repeat(170)}">Long</a>`
    ).join('')
    const context: Record<string, unknown> = {}
    const first = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      { ...config(), discovery: 'links', maxDepth: '1', maxPages: '5000' },
      undefined,
      context
    )
    expect(first.hasMore).toBe(false)
    expect(context.listingCapped).toBe(true)
  })

  it('restarts the listing from an unreadable crawl cursor', async () => {
    const error = await websiteConnector
      .listDocuments(`X-Api-Key: ${KEY}`, { ...config(), discovery: 'links' }, 'crawl:{', {})
      .catch((caught: unknown) => caught)
    expect(websiteConnector.isListingCursorInvalidError?.(error)).toBe(true)
  })

  it('hands the sync a crawled page that opts out, so a copy indexed before is withdrawn', async () => {
    const listed = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      { ...config(), discovery: 'links', maxDepth: '1' },
      undefined,
      {}
    )
    expect(
      listed.documents.find((document) => document.externalId === `${site}/hidden`)
    ).toMatchObject({
      skippedReason: 'The page asks not to be indexed',
      skippedExistingDisposition: 'replace',
    })
  })

  it('withdraws a crawled page that is now gone, even from a crawl that could not read every page', async () => {
    extraLinks = '<a href="/gone">Gone</a>'
    for (const incomplete of [false, true]) {
      lockedLink = incomplete
      const context: Record<string, unknown> = {}
      const listed = await websiteConnector.listDocuments(
        `X-Api-Key: ${KEY}`,
        { ...config(), discovery: 'links', maxDepth: '1' },
        undefined,
        context
      )
      expect(context.reconciliationUnsafe).toBe(incomplete || undefined)
      expect(
        listed.documents.find((document) => document.externalId === `${site}/gone`)
      ).toMatchObject({
        skippedReason: 'The page no longer exists on the site',
        skippedExistingDisposition: 'replace',
      })
    }
  })

  it('counts a page listed under the URL it redirects to once against the page cap', async () => {
    bareHome = true
    extraLinks = '<a href="/old-guide">Guide</a>'
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '2', maxPages: '3' })
    expect(urls).toContain(`${site}/guide/`)
    expect(urls).toContain(`${site}/guide/intro`)
  })

  it('keeps reading the pages a capped crawl admitted, across slices', async () => {
    extraLinks = Array.from({ length: 70 }, (_, index) => `<a href="/many-${index}">Page</a>`).join(
      ''
    )
    const context: Record<string, unknown> = {}
    const urls = await listAll(
      { ...config(), discovery: 'links', maxDepth: '1', maxPages: '60' },
      context
    )
    // The home page and the three pages it links first take four of the 60 admissions.
    expect(urls).toContain(`${site}/many-55`)
    expect(urls).not.toContain(`${site}/many-56`)
    expect(context.listingCapped).toBe(true)
  })

  it('moves on to the next depth when a narrower robots.txt empties the level it resumes', async () => {
    // A frontier saved before robots.txt began disallowing every page left at its depth.
    const cursor = `crawl:${JSON.stringify({
      depth: 1,
      level: [`${site}/private/a`],
      next: [`${site}/benefits`],
      seen: [],
      admitted: 3,
      listed: 1,
      capped: false,
    })}`
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '3' }, {}, cursor)
    expect(urls).toContain(`${site}/benefits`)
  })

  it('charges a redirect hop to the Crawl-delay', async () => {
    crawlDelay = '0.2'
    await listAll({ siteUrl: `${site}/guide`, discovery: 'links' })
    const at = (path: string) => pageRequests.find((request) => request.path === path)?.at ?? 0
    expect(at('/guide')).toBeGreaterThan(0)
    expect(at('/guide/') - at('/guide')).toBeGreaterThanOrEqual(150)
    expect(at('/guide/intro') - at('/guide')).toBeGreaterThanOrEqual(350)
  })

  it('paces sitemap requests by the Crawl-delay', async () => {
    crawlDelay = '0.2'
    await listAll({ ...config(), discovery: 'sitemap' })
    expect(sitemapRequests.length).toBeGreaterThanOrEqual(2)
    for (let index = 1; index < sitemapRequests.length; index++)
      expect(
        (sitemapRequests[index] ?? 0) - (sitemapRequests[index - 1] ?? 0)
      ).toBeGreaterThanOrEqual(150)
  })

  it('does not take a start page that links nowhere as proof the rest of the site is gone', async () => {
    const context: Record<string, unknown> = {}
    expect(await listAll({ siteUrl: `${site}/secret`, discovery: 'links' }, context)).toEqual([
      `${site}/secret`,
    ])
    expect(context.reconciliationUnsafe).toBe(true)
  })

  it('resolves relative links against the URL a redirect served the page from', async () => {
    const urls = await listAll({ siteUrl: `${site}/guide`, discovery: 'links' })
    expect(urls).toContain(`${site}/guide/intro`)
  })

  it('follows no links from a page whose X-Robots-Tag forbids it, but still lists the page', async () => {
    extraLinks = '<a href="/header-nofollow">Tagged</a><a href="/image-policy">Images</a>'
    const urls = await listAll({ ...config(), discovery: 'links', maxDepth: '2' })
    expect(urls).toContain(`${site}/header-nofollow`)
    const paths = pageRequests.map((request) => request.path)
    expect(paths).not.toContain('/unfollowed')
    expect(paths).toContain('/followed')
  })

  it('reads a start page outside the include paths for its links without listing it', async () => {
    const urls = await listAll({ ...config(), discovery: 'links', includePaths: '/benefits' })
    expect(urls).toEqual([`${site}/benefits`])
  })

  it('lets a start page outside the include paths redirect before its links are read', async () => {
    const urls = await listAll({
      siteUrl: `${site}/guide`,
      discovery: 'links',
      includePaths: '/guide/intro',
    })
    expect(urls).toEqual([`${site}/guide/intro`])
  })

  it('validates a site whose first page with text is several links from the start', async () => {
    expect(
      await websiteConnector.validateConfig(`X-Api-Key: ${KEY}`, {
        siteUrl: `${site}/chain`,
        discovery: 'links',
      })
    ).toEqual({ valid: true })
  })

  it('holds link validation to its deadline when a page stalls', async () => {
    const timeout = AbortSignal.timeout.bind(AbortSignal)
    const spy = vi
      .spyOn(AbortSignal, 'timeout')
      // 20_000 is VALIDATE_DEADLINE_MS; every other deadline stays real.
      .mockImplementation((ms) => timeout(ms === 20_000 ? 300 : ms))
    const started = Date.now()
    try {
      expect(
        await websiteConnector.validateConfig(`X-Api-Key: ${KEY}`, {
          siteUrl: `${site}/stall`,
          discovery: 'links',
        })
      ).toEqual({ valid: false, error: expect.stringContaining('did not answer') })
    } finally {
      spy.mockRestore()
    }
    expect(Date.now() - started).toBeLessThan(5_000)
  })

  it('waits the Crawl-delay before retrying a page request', async () => {
    crawlDelay = '1.5'
    flakyFailures = 1
    const document = await websiteConnector.getDocument(
      `X-Api-Key: ${KEY}`,
      config(),
      `${site}/flaky`,
      {}
    )
    expect(document?.content).toContain('Back')
    const [first, second] = pageRequests.map((request) => request.at)
    expect((second ?? 0) - (first ?? 0)).toBeGreaterThanOrEqual(1_450)
  })
})
