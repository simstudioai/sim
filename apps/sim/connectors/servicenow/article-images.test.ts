import { jsonResponse } from '@sim/testing/helpers/http'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { servicenowConnector } from '@/connectors/servicenow/servicenow'
import type { ExternalDocumentList } from '@/connectors/types'
import { CONNECTOR_MAX_FILE_BYTES } from '@/connectors/utils'

const INSTANCE_URL = 'https://acme.service-now.com'
const CONFIG = {
  instanceUrl: INSTANCE_URL,
  username: 'svc',
  contentType: 'kb_knowledge',
  imageAttachments: 'semantic',
} as const

const sysId = (id: number) => id.toString(16).padStart(32, '0')
const field = (value: string) => ({ display_value: value, value })
const imageId = (article: number, image: number) => `image:${sysId(article)}:${sysId(image)}`

/** An inline image the way ServiceNow stores it: instance-relative, with `=` escaped. */
const shows = (image: number) =>
  `<p><img src="/sys_attachment.do?sys_id&#61;${sysId(image)}" alt="" width="640" /></p>`

interface FakeArticle {
  id: number
  text: string
  title?: string
  state?: string
  category?: string
  updatedOn?: string
}

interface FakeAttachment {
  id: number
  fileName?: string
  type?: string
  size?: number
  table?: string
  /** The record the file is attached to, when it is not the one a test is about. */
  recordId?: string
  hash?: string
  /** The connector's account may not read it, so ServiceNow leaves it out of results. */
  hidden?: boolean
}

const instance = {
  articles: [] as FakeArticle[],
  attachments: [] as FakeAttachment[],
  attachmentListing: undefined as ((request: number) => Response | undefined) | undefined,
  file: () => new Response(Buffer.from('image bytes')),
}
let requests: { url: URL; init: RequestInit }[] = []

const attachmentRow = (attachment: FakeAttachment) => ({
  sys_id: sysId(attachment.id),
  table_name: attachment.table ?? 'kb_knowledge',
  table_sys_id: attachment.recordId ?? sysId(0),
  file_name: attachment.fileName ?? 'Pasted image.png',
  content_type: attachment.type ?? 'image/png',
  size_bytes: String(attachment.size ?? 40_000),
  sys_updated_on: '2026-01-01 00:00:00',
  hash: attachment.hash ?? sysId(attachment.id).repeat(2),
})

/** Newest first by id, as the connector orders its listing. */
const savedAt = (id: number) =>
  new Date(Date.UTC(2026, 1, 1) - id * 1000).toISOString().slice(0, 19).replace('T', ' ')

const articleRow = (article: FakeArticle) => ({
  sys_id: field(sysId(article.id)),
  short_description: field(article.title ?? `Article ${article.id}`),
  text: field(article.text),
  workflow_state: field(article.state ?? 'published'),
  kb_category: field(article.category ?? 'Network'),
  sys_updated_on: field(article.updatedOn ?? savedAt(article.id)),
})

const listings = () =>
  requests.filter(({ url }) => url.pathname === '/api/now/attachment').map(({ url }) => url)

async function answer(url: URL): Promise<Response> {
  const [, , , resource, id, file] = url.pathname.split('/')
  if (resource === 'table') {
    const recordId = url.pathname.split('/')[5]
    if (recordId) {
      const article = instance.articles.find((row) => sysId(row.id) === recordId)
      return article
        ? jsonResponse({ result: articleRow(article) })
        : jsonResponse({ error: { message: 'No Record found' } }, { status: 404 })
    }
    const offset = Number(url.searchParams.get('sysparm_offset'))
    const rows = instance.articles.slice(
      offset,
      offset + Number(url.searchParams.get('sysparm_limit'))
    )
    return jsonResponse(
      { result: rows.map(articleRow) },
      { headers: { 'X-Total-Count': String(instance.articles.length) } }
    )
  }
  if (!id) {
    const overridden = instance.attachmentListing?.(listings().length)
    if (overridden) return overridden
    const query = url.searchParams.get('sysparm_query') ?? ''
    const wanted = query.replace('sys_idIN', '').split(',')
    return jsonResponse({
      result: instance.attachments
        .filter((row) => !row.hidden && wanted.includes(sysId(row.id)))
        .slice(0, Number(url.searchParams.get('sysparm_limit')))
        .map(attachmentRow),
    })
  }
  if (file !== 'file') throw new Error(`Unexpected request: ${url}`)
  return instance.file()
}

beforeEach(() => {
  requests = []
  instance.articles = []
  instance.attachments = []
  instance.attachmentListing = undefined
  instance.file = () => new Response(Buffer.from('image bytes'))
  vi.stubGlobal('fetch', async function follow(input: string, init: RequestInit = {}) {
    const url = new URL(input)
    requests.push({ url, init })
    const response = url.origin === INSTANCE_URL ? await answer(url) : new Response('elsewhere')
    const location = response.headers.get('location')
    /** Real fetch follows a redirect unless told not to. */
    if (location && response.status >= 300 && response.status < 400 && init.redirect !== 'manual')
      return follow(new URL(location, url).href, init)
    return response
  })
})

/** Runs a listing to its end the way the sync engine does, keeping every page. */
async function listPages(config: Record<string, unknown> = CONFIG) {
  const syncContext: Record<string, unknown> = {}
  const pages: ExternalDocumentList[] = []
  let cursor: string | undefined
  do {
    const page = await servicenowConnector.listDocuments('key', config, cursor, syncContext)
    pages.push(page)
    cursor = page.nextCursor
    syncContext.listingState = structuredClone(page.listingState)
  } while (cursor)
  return pages
}

const listed = async (config?: Record<string, unknown>) =>
  (await listPages(config)).flatMap((page) => page.documents)
const listedIds = async (config?: Record<string, unknown>) =>
  (await listed(config)).map((document) => document.externalId)

describe('listing article images', () => {
  it('lists each image an article shows once, under its article', async () => {
    instance.articles = [
      {
        id: 1,
        title: 'Set up VPN',
        text: `<p>Open it.</p>${shows(10)}${shows(10)}`,
        category: 'IT',
      },
    ]
    instance.attachments = [{ id: 10, fileName: 'Pasted image.png' }]

    const [article, image, ...rest] = await listed()

    expect(rest).toEqual([])
    expect(image).toMatchObject({
      externalId: imageId(1, 10),
      title: 'Set up VPN - Pasted image.png',
      mimeType: 'image/png',
      contentDeferred: true,
      sourceUrl: article.sourceUrl,
    })
    const tags = (document: typeof image) => servicenowConnector.mapTags?.(document.metadata ?? {})
    expect(tags(image)).toEqual({
      ...tags(article),
      lastUpdated: new Date('2026-01-01T00:00:00Z'),
    })
    expect(tags(image)).toMatchObject({ type: 'KB Article', category: 'IT', state: 'published' })
  })

  it.each([
    [
      'an absolute link with other parameters',
      `${INSTANCE_URL}/sys_attachment.do?view=true&amp;sys_id=`,
    ],
    ['a link without a leading slash', 'sys_attachment.do?sys_id='],
    ['a link to a renamed instance', 'https://old.service-now.com/sys_attachment.do?sys_id='],
  ])('finds an image behind %s', async (_name, link) => {
    instance.articles = [{ id: 1, text: `Text <IMG class='a' SRC='${link}${sysId(10)}'>` }]
    instance.attachments = [{ id: 10 }]

    expect(await listedIds()).toContain(imageId(1, 10))
  })

  it('sends its requests and credentials only to the configured instance', async () => {
    instance.articles = [
      {
        id: 1,
        text: [
          `<img src="https://evil.example.com/sys_attachment.do?sys_id=${sysId(10)}">`,
          '<img src="https://cdn.example.com/banner.png">',
          '<img src="data:image/png;base64,AAAA">',
        ].join('Text'),
      },
    ]
    instance.attachments = [{ id: 10 }]

    for (const document of await listed()) {
      if (document.contentDeferred)
        await servicenowConnector.getDocument('key', CONFIG, document.externalId)
    }

    expect(requests.some(({ url }) => url.pathname.endsWith('/file'))).toBe(true)
    expect(new Set(requests.map(({ url }) => url.origin))).toEqual(new Set([INSTANCE_URL]))
  })

  it.each(['lookup', 'download'])(
    'does not follow a %s redirect off the instance',
    async (request) => {
      instance.articles = [{ id: 1, text: `Text ${shows(10)}` }]
      instance.attachments = [{ id: 10 }]
      const away = () =>
        new Response(null, { status: 302, headers: { location: 'https://evil.example.com/x' } })
      if (request === 'lookup') instance.attachmentListing = away
      else instance.file = away

      await servicenowConnector.getDocument('key', CONFIG, imageId(1, 10)).catch(() => undefined)

      expect(new Set(requests.map(({ url }) => url.origin))).toEqual(new Set([INSTANCE_URL]))
    }
  )

  it('leaves out files that are not readable images of a knowledge record', async () => {
    instance.articles = [
      { id: 1, text: `Text ${[10, 11, 12, 13, 14, 15, 16, 17, 18, 19].map(shows).join('')}` },
    ]
    instance.attachments = [
      { id: 10, type: 'image/svg+xml' },
      { id: 11, size: 900 },
      { id: 12, hidden: true },
      /** Any author who knows its id can link a file of another record. */
      { id: 13, table: 'sn_hr_core_case' },
      { id: 14, type: 'image/jpg; charset=binary' },
      { id: 15, table: 'ZZ_YYkb_knowledge' },
      { id: 16, table: 'x_acme_article', recordId: sysId(1) },
      /** Knowledge tables that hold no article content. */
      { id: 17, table: 'kb_submission' },
      { id: 18, table: 'kb_feedback' },
      { id: 19, table: 'kb_template_how_to' },
    ]

    expect(await listedIds()).toEqual([sysId(1), ...[14, 15, 16, 19].map((id) => imageId(1, id))])
  })

  it('lists no images of an article the connector filters out', async () => {
    instance.articles = [
      { id: 1, text: `Text ${shows(10)}`, state: 'retired' },
      { id: 2, text: `Text ${shows(11)}` },
    ]
    instance.attachments = [{ id: 10 }, { id: 11 }]

    expect(await listedIds()).toEqual([sysId(2), imageId(2, 11)])
  })

  it('lists the images of an article that has no text', async () => {
    instance.articles = [{ id: 1, text: shows(10) }]
    instance.attachments = [{ id: 10 }]

    expect(await listedIds()).toEqual([imageId(1, 10)])
  })

  it('shows an oversized image as skipped', async () => {
    instance.articles = [{ id: 1, text: shows(10) }]
    instance.attachments = [{ id: 10, size: CONNECTOR_MAX_FILE_BYTES + 1 }]

    const [image] = await listed()
    expect(image.skippedReason).toContain('size limit')
  })

  it('finds every image of a page whose images need several lookups', async () => {
    const images = Array.from({ length: 250 }, (_, index) => 1_000 + index)
    instance.articles = [{ id: 1, text: `Text ${images.map(shows).join('')}` }]
    instance.attachments = images.map((id) => ({ id }))

    expect(await listedIds()).toHaveLength(251)
    /** Some proxies in front of an instance refuse a URL over 8 KB. */
    for (const url of listings()) expect(url.href.length).toBeLessThan(8_000)
  })

  it('lists the images of an article saved while the listing ran', async () => {
    instance.articles = Array.from({ length: 101 }, (_, id) => ({ id: id + 1, text: 'Text' }))
    instance.attachments = [{ id: 900 }]
    const syncContext: Record<string, unknown> = {}
    const first = await servicenowConnector.listDocuments('key', CONFIG, undefined, syncContext)
    syncContext.listingState = first.listingState

    instance.articles[50] = { ...instance.articles[50], text: `Text ${shows(900)}` }
    instance.articles.unshift({
      ...instance.articles.splice(50, 1)[0],
      updatedOn: '2026-03-01 00:00:00',
    })
    const last = await servicenowConnector.listDocuments(
      'key',
      CONFIG,
      first.nextCursor,
      syncContext
    )

    expect(last.documents.map((document) => document.externalId)).toContain(imageId(51, 900))
    expect(last.reconciliationSafe).toBe(true)
  })

  it.each([
    ['is off', { ...CONFIG, imageAttachments: 'off' }],
    ['was never chosen', { ...CONFIG, imageAttachments: undefined }],
    ['is on for incidents', { ...CONFIG, contentType: 'incident' }],
  ])('reads no attachments when image reading %s', async (_name, config) => {
    instance.articles = [{ id: 1, text: `Text ${shows(10)}` }]
    instance.attachments = [{ id: 10 }]

    await listed(config)

    expect(listings()).toEqual([])
  })
})

describe('an attachment listing that fails', () => {
  it('still lists articles, blocks deletions, and adds up over the pages', async () => {
    instance.articles = Array.from({ length: 250 }, (_, id) => ({
      id: id + 1,
      text: `Text ${shows(1_000 + id)}`,
    }))
    instance.attachments = instance.articles.map((_, id) => ({ id: 1_000 + id }))
    instance.attachmentListing = (request) =>
      request === 2 ? undefined : new Response('denied', { status: 403 })

    const pages = await listPages()

    const ids = [
      ...new Set(pages.flatMap((page) => page.documents.map((document) => document.externalId))),
    ]
    expect(ids.filter((id) => !id.startsWith('image:'))).toHaveLength(250)
    expect(ids.filter((id) => id.startsWith('image:'))).toHaveLength(100)
    expect(pages.map((page) => page.listingFailures?.count)).toEqual([1, 1, 2])
    expect(pages.map((page) => page.reconciliationSafe)).toEqual([false, false, false])
    expect(pages[2].listingFailures?.samples[0]).toMatchObject({
      status: 403,
      reasons: ['attachment_access_denied'],
    })
  })

  it.each([
    [
      'an error in a 200 answer',
      () => jsonResponse({ error: { message: 'cancelled' }, result: [] }),
    ],
    ['no list in a 200 answer', () => jsonResponse({ status: 'failure' })],
    ['a page that is not JSON', () => new Response('<html></html>')],
  ])('does not take %s for the images being gone', async (_name, answerWith) => {
    instance.articles = [{ id: 1, text: `Text ${shows(10)}` }]
    instance.attachments = [{ id: 10 }]
    instance.attachmentListing = answerWith

    const [page] = await listPages()

    expect(page.documents.map((document) => document.externalId)).toEqual([sysId(1)])
    expect(page).toMatchObject({ reconciliationSafe: false, listingFailures: { count: 1 } })
  })

  it('counts a failure once when the sync replays its page', async () => {
    instance.articles = Array.from({ length: 250 }, (_, id) => ({
      id: id + 1,
      text: `Text ${shows(1_000 + id)}`,
    }))
    instance.attachmentListing = () => new Response('unavailable', { status: 500 })
    const syncContext: Record<string, unknown> = {}
    const first = await servicenowConnector.listDocuments('key', CONFIG, undefined, syncContext)
    const replay = async () => {
      syncContext.listingState = structuredClone(first.listingState)
      return servicenowConnector.listDocuments('key', CONFIG, first.nextCursor, syncContext)
    }

    const counts = [
      (await replay()).listingFailures?.count,
      (await replay()).listingFailures?.count,
    ]

    expect(counts).toEqual([2, 2])
  })

  it('stops asking after repeated failures, so articles do not wait on them', async () => {
    instance.articles = Array.from({ length: 450 }, (_, id) => ({
      id: id + 1,
      text: `Text ${shows(1_000 + id)}`,
    }))
    instance.attachmentListing = () => new Response('unavailable', { status: 500 })

    const pages = await listPages()

    const ids = pages.flatMap((page) => page.documents.map((document) => document.externalId))
    expect(new Set(ids)).toEqual(new Set(instance.articles.map((article) => sysId(article.id))))
    expect(listings()).toHaveLength(3)
    expect(pages.at(-1)).toMatchObject({ reconciliationSafe: false, listingFailures: { count: 3 } })
  })

  it('backs the sync off when ServiceNow limits the rate', async () => {
    instance.articles = [{ id: 1, text: shows(10) }]
    instance.attachmentListing = () =>
      /** Longer than the retry budget, so the request fails at once instead of waiting. */
      new Response(null, { status: 429, headers: { 'Retry-After': '3600' } })

    await expect(listed()).rejects.toMatchObject({ status: 429 })
  })
})

describe('reading an article image', () => {
  const { getDocument } = servicenowConnector
  const match = (candidate = '', stored = '') =>
    servicenowConnector.matchContentHash?.(candidate, stored)
  const listedHash = async () => (await listed()).at(-1)?.contentHash
  const readHash = async () => (await getDocument('key', CONFIG, imageId(1, 10)))?.contentHash

  beforeEach(() => {
    instance.articles = [{ id: 1, title: 'Set up VPN', text: `Text ${shows(10)}` }]
    instance.attachments = [{ id: 10 }]
  })

  it('hands over the original under the hash its listing expects', async () => {
    const image = await getDocument('key', CONFIG, imageId(1, 10))

    expect(image?.sourceFile).toEqual({
      bytes: Buffer.from('image bytes'),
      fileName: 'Pasted image.png',
      mimeType: 'image/png',
    })
    expect(match(await listedHash(), image?.contentHash)).toBe('current')
  })

  it('reads an image whose stored hash came from a listing, not a read', async () => {
    instance.attachments = [{ id: 10, size: CONNECTOR_MAX_FILE_BYTES + 1 }]
    const stored = await listedHash()
    instance.attachments = [{ id: 10 }]
    instance.articles[0].category = 'VPN'

    expect(match(await readHash(), stored)).toBe('stale')
  })

  it('leaves the image alone when only the text of its article was edited', async () => {
    const stored = await readHash()
    instance.articles[0] = {
      ...instance.articles[0],
      text: `New text ${shows(10)}`,
      updatedOn: '2026-03-01 00:00:00',
    }

    expect(match(await listedHash(), stored)).toBe('current')
  })

  it.each([
    ['the image changed', () => (instance.attachments[0].hash = 'f'.repeat(64))],
    ['the article was renamed', () => (instance.articles[0].title = 'Connect to VPN')],
  ])('reads the image again when %s', async (_name, change) => {
    const stored = await readHash()
    change()

    expect(match(await listedHash(), stored)).toBe('stale')
    expect(match(await readHash(), stored)).toBe('stale')
  })

  it.each([403, 302])(
    'reports a download answered with %i as that image failing, not as the image being gone',
    async (status) => {
      instance.file = () => new Response(null, { status })

      await expect(getDocument('key', CONFIG, imageId(1, 10))).rejects.toMatchObject({ status })
    }
  )

  it.each(['image:../../x:y', `image:${sysId(1)}:../${sysId(10)}`, `image:${sysId(1)}`])(
    'sends no request for the malformed identity %s',
    async (externalId) => {
      expect(await getDocument('key', CONFIG, externalId)).toBeNull()
      expect(requests).toEqual([])
    }
  )
})
