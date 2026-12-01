/**
 * The website connector against real HTTP servers through the SSRF-guarded fetch: sitemap index
 * discovery (including a gzipped child), robots.txt, scope rules, configured headers, redirects that
 * leave the site, the listing cap, and page extraction.
 */
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { gzipSync } from 'node:zlib'
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { websiteConnector } from '@/connectors/website/website'

const KEY = 'synthetic-site-key'
let site = ''
let foreign = ''
let foreignRequests: IncomingMessage[] = []
let robotsStatus = 200
let missingChild = false
let missingIndex = false
let faqBody = '<p>Original answer.</p>'

function listen(server: Server, host: string): Promise<string> {
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () =>
      resolve(`http://${host}:${(server.address() as AddressInfo).port}`)
    )
  )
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
  const path = new URL(request.url ?? '/', site).pathname
  switch (path) {
    case '/robots.txt':
      if (robotsStatus !== 200) return send(robotsStatus, 'text/plain', 'error')
      return send(
        200,
        'text/plain',
        `User-agent: *\nDisallow: /private\nSitemap: ${site}/sitemap-index.xml\n`
      )
    case '/sitemap-index.xml':
      if (missingIndex) return send(404, 'text/plain', '')
      return send(
        200,
        'application/xml',
        `<?xml version="1.0"?><sitemapindex><sitemap><loc>${site}/pages.xml</loc></sitemap><sitemap><loc>${site}/more.xml.gz</loc></sitemap><sitemap><loc>${foreign}/elsewhere.xml</loc></sitemap></sitemapindex>`
      )
    case '/pages.xml':
      return send(
        200,
        'application/xml',
        `<urlset>${[
          `<url><loc>${site}/benefits</loc><lastmod>2026-11-01</lastmod></url>`,
          `<url><loc>${site}/private/salaries</loc></url>`,
          `<url><loc>${foreign}/off-site</loc></url>`,
          `<url><loc>${site}/benefits.pdf</loc></url>`,
          `<url><loc>${site}/moved</loc></url>`,
          `<url><loc>${site}/gone</loc></url>`,
          `<url><loc>${site}/hidden</loc></url>`,
          `<url><loc>${site}/huge</loc></url>`,
          `<url><loc>${site}/renamed</loc></url>`,
        ].join('')}</urlset>`
      )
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
      return send(
        200,
        'text/html; charset=utf-8',
        page('Benefits', '<h1>Medical plans</h1><ul><li>Plan A</li><li>Plan B</li></ul>')
      )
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
        page('Hidden', '<p>Draft</p>', '<meta name="robots" content="noindex">')
      )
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
  robotsStatus = 200
  missingChild = false
  missingIndex = false
  faqBody = '<p>Original answer.</p>'
})

async function listAll(sourceConfig: Record<string, unknown>, syncContext = {}) {
  const urls: string[] = []
  let cursor: string | undefined
  do {
    const page = await websiteConnector.listDocuments(
      `X-Api-Key: ${KEY}`,
      sourceConfig,
      cursor,
      syncContext
    )
    urls.push(...page.documents.map((document) => document.externalId))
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

  it('refuses a redirect off the site or out of scope before it is followed', async () => {
    await expect(
      websiteConnector.getDocument(`X-Api-Key: ${KEY}`, config(), `${site}/moved`, {})
    ).rejects.toThrow('off its host')
    expect(foreignRequests).toHaveLength(0)
    await expect(
      websiteConnector.getDocument(`X-Api-Key: ${KEY}`, config(), `${site}/renamed`, {})
    ).rejects.toThrow('outside the configured scope')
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
  })

  it('marks a listing cut by the page cap so absent pages are not reconciled away', async () => {
    const context: Record<string, unknown> = {}
    expect(await listAll({ ...config(), maxPages: '2' }, context)).toHaveLength(2)
    expect(context.listingCapped).toBe(true)
    const complete: Record<string, unknown> = {}
    await listAll({ ...config(), maxPages: '7' }, complete)
    expect(complete.listingCapped).toBeUndefined()
  })

  it('fails the sync rather than guess when robots.txt or a listed sitemap cannot be read', async () => {
    robotsStatus = 403
    await expect(listAll(config())).rejects.toThrow('status 403')
    robotsStatus = 200
    missingChild = true
    await expect(listAll(config())).rejects.toThrow('unavailable')
    missingChild = false
    missingIndex = true
    await expect(listAll(config())).rejects.toThrow('unavailable')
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
})
