import { createDeferred, flushMacrotask } from '@sim/testing'
import { describe, expect, it, vi } from 'vitest'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import { readLucidMcp, searchLucidMcp } from '@/lib/knowledge/live/lucid-mcp'
import type { ManagedSearchMcpClient } from '@/lib/knowledge/live/managed-mcp'

const ID = '0b6a3f0e-5a52-4c55-9d8c-6d2f2a1b9c11'
const COUNTS = [3, 0, 2, 1]
const TITLE = 'Fixture diagram'
const metadataRow = {
  documentId: ID,
  viewUrl: `https://lucid.app/lucidchart/${ID}/view`,
  product: 'lucidchart',
  title: TITLE,
  version: 7,
  pageCount: COUNTS.length,
  lastModified: '2026-10-01T12:00:00Z',
}

function manifest(extra: Record<string, unknown> = {}) {
  return {
    document_id: ID,
    edit_url: `https://lucid.app/lucidchart/${ID}/edit`,
    title: TITLE,
    metadata: { page_count: COUNTS.length, page_region_counts: COUNTS, ...extra },
  }
}

function regionResponse(pageIndex: number, region: number) {
  const pageId = `page-${pageIndex}`
  return {
    ...manifest({ page_index: pageIndex + 1 }),
    page_index: pageIndex + 1,
    page_id: pageId,
    text: JSON.stringify({
      pages: [
        {
          pageIndex,
          pageId,
          pageTitle: `Page ${pageIndex + 1}`,
          totalChunks: COUNTS[pageIndex],
          requestedChunks: COUNTS[pageIndex]
            ? [{ chunkIndex: region, data: { label: `p${pageIndex}r${region}` } }]
            : [],
        },
      ],
    }),
  }
}

/** Region fetches settle in reverse request order, after a number of ticks, to expose ordering. */
function lucidClient(options: { corruptFirstRegion?: boolean } = {}) {
  let inFlight = 0
  let maxInFlight = 0
  let regionCalls = 0
  const client: ManagedSearchMcpClient = {
    async call(name, args) {
      if (name === 'lucid_get_document_metadata') return metadataRow
      if (args.metadata_only) return manifest()
      const pageIndex = Number(args.page_index) - 1
      const region = Array.isArray(args.region_index) ? Number(args.region_index[0]) - 1 : 0
      const call = regionCalls++
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      for (let tick = 0; tick < 10 - call; tick++) await Promise.resolve()
      inFlight--
      const response = regionResponse(pageIndex, region)
      return options.corruptFirstRegion && call === 0 ? { ...response, page_id: 'other' } : response
    },
  }
  return { client, maxInFlight: () => maxInFlight, regionCalls: () => regionCalls }
}

const REFERENCE = { id: ID, kind: 'lucidchart', revision: '7' }

describe('readLucidMcp', () => {
  it('fetches at most four regions at once and assembles them in page and region order', async () => {
    const { client, maxInFlight, regionCalls } = lucidClient()
    const document = await readLucidMcp(client, REFERENCE)
    expect(regionCalls()).toBe(7)
    expect(maxInFlight()).toBe(4)
    const pages = JSON.parse(document.content ?? '').pages as {
      pageId: string
      requestedChunks: { data: { label: string } }[]
    }[]
    expect(pages.map((page) => page.pageId)).toEqual(['page-0', 'page-1', 'page-2', 'page-3'])
    expect(pages.map((page) => page.requestedChunks.map((chunk) => chunk.data.label))).toEqual([
      ['p0r0', 'p0r1', 'p0r2'],
      [],
      ['p2r0', 'p2r1'],
      ['p3r0'],
    ])
  })

  it('stops scheduling region fetches once a region fails validation', async () => {
    const { client, regionCalls } = lucidClient({ corruptFirstRegion: true })
    await expect(readLucidMcp(client, REFERENCE)).rejects.toThrow(/mismatched page regions/)
    expect(regionCalls()).toBe(4)
  })
})

/** Search results whose metadata reads settle in order; `fail` names the ids whose read rejects. */
function searchClient(ids: string[], fail: (id: string) => Error | undefined) {
  const client: ManagedSearchMcpClient = {
    async call(name, args) {
      if (name === 'search')
        return {
          results: ids.map((id) => ({ id, url: `https://lucid.app/lucidchart/${id}/edit` })),
        }
      const id = String(args.document_id)
      const error = fail(id)
      if (error) throw error
      return {
        ...metadataRow,
        documentId: id,
        viewUrl: `https://lucid.app/lucidchart/${id}/view`,
      }
    },
  }
  return client
}

const SEARCH_IDS = [1, 2, 3, 4].map((n) => `0b6a3f0e-5a52-4c55-9d8c-6d2f2a1b9c2${n}`)

/** What a read rejects with when the account's search deadline aborts it. */
const aborted = new DOMException('The operation timed out.', 'TimeoutError')

describe('searchLucidMcp', () => {
  describe('refusals', () => {
    const refusalOf = (query: string, client = searchClient([], () => undefined)) =>
      searchLucidMcp(client, { query, limit: 10, scopes: [] }).catch((error: unknown) => error)

    it.each([
      ['a search without terms', '', 'query_required'],
      ['terms over 400 characters', 'x'.repeat(401), 'query_too_long'],
    ])('names why it refuses %s', async (_, query, refusal) => {
      expect(await refusalOf(query)).toMatchObject({ status: 'unavailable', refusal })
    })

    it('names a search answer it cannot use as an invalid response', async () => {
      const client: ManagedSearchMcpClient = { call: async () => ({ results: 'unexpected' }) }
      expect(await refusalOf('roadmap', client)).toMatchObject({ refusal: 'invalid_response' })
    })
  })

  it('keeps the documents already read when the deadline aborts a metadata read', async () => {
    const page = await searchLucidMcp(
      searchClient(SEARCH_IDS, (id) => (id === SEARCH_IDS[2] ? aborted : undefined)),
      { query: 'roadmap', limit: 10, scopes: [] }
    )
    expect(page.documents.map((document) => document.id)).toEqual([
      SEARCH_IDS[0],
      SEARCH_IDS[1],
      SEARCH_IDS[3],
    ])
    expect(page.partial).toBe(true)
  })

  describe('coverage', () => {
    const ELEVEN_IDS = Array.from(
      { length: 11 },
      (_, n) => `0b6a3f0e-5a52-4c55-9d8c-6d2f2a1b9c${String(n + 30)}`
    )
    const search = (ids: string[], filters?: { startDate?: string; endDate?: string }) =>
      searchLucidMcp(
        searchClient(ids, () => undefined),
        { query: 'roadmap', limit: 10, scopes: [], filters }
      )

    it('reports more candidates than were read as more results, not a coverage gap', async () => {
      const page = await search(ELEVEN_IDS)
      expect(page.documents).toHaveLength(10)
      expect(page.hasMore).toBe(true)
      expect(page.partial).toBe(false)
    })

    it('reads every candidate it lists in one round, not one slow read after another', async () => {
      const client = searchClient(ELEVEN_IDS, () => undefined)
      const answer = client.call.bind(client)
      const metadataStarted = vi.fn()
      const release = createDeferred<void>()
      client.call = async (name, args) => {
        if (name === 'lucid_get_document_metadata') {
          metadataStarted()
          await release.promise
        }
        return answer(name, args)
      }
      const page = searchLucidMcp(client, { query: 'roadmap', limit: 10, scopes: [] })
      await flushMacrotask()
      expect(metadataStarted).toHaveBeenCalledTimes(10)
      release.resolve()
      expect((await page).documents).toHaveLength(10)
    })

    it('treats a start date as complete, since Lucid applies it to the search itself', async () => {
      const client = searchClient(ELEVEN_IDS, () => undefined)
      const call = vi.spyOn(client, 'call')
      const page = await searchLucidMcp(client, {
        query: 'roadmap',
        limit: 10,
        scopes: [],
        filters: { startDate: '2026-09-01T00:00:00Z' },
      })
      expect(call).toHaveBeenCalledWith(
        'search',
        expect.objectContaining({ last_modified_after: expect.any(String) })
      )
      expect(page.hasMore).toBe(true)
      expect(page.partial).toBe(false)
    })

    it('reports an end date checked only on a capped candidate list as a coverage gap', async () => {
      const page = await search(ELEVEN_IDS, { endDate: '2026-12-01T00:00:00Z' })
      expect(page.partial).toBe(true)
    })
  })

  it('reports a provider rate limit instead of a partial page', async () => {
    const limited = new NativeSearchError('rate_limited', 'Provider rate limit reached.', 30)
    await expect(
      searchLucidMcp(
        searchClient(SEARCH_IDS, (id) => (id === SEARCH_IDS[2] ? limited : undefined)),
        { query: 'roadmap', limit: 10, scopes: [] }
      )
    ).rejects.toBe(limited)
  })

  it('reports a provider rate limit even when another read was aborted first', async () => {
    const limited = new NativeSearchError('rate_limited', 'Provider rate limit reached.', 30)
    const failures = new Map<string, Error>([
      [SEARCH_IDS[1], aborted],
      [SEARCH_IDS[2], limited],
    ])
    await expect(
      searchLucidMcp(
        searchClient(SEARCH_IDS, (id) => failures.get(id)),
        { query: 'roadmap', limit: 10, scopes: [] }
      )
    ).rejects.toBe(limited)
  })

  it('searches within a document while its metadata is still being read', async () => {
    const answers = createDeferred<void>()
    const started: string[] = []
    const client: ManagedSearchMcpClient = {
      async call(name) {
        started.push(name)
        await answers.promise
        if (name === 'lucid_get_document_metadata') return metadataRow
        return {
          document_id: ID,
          edit_url: `https://lucid.app/lucidchart/${ID}/edit`,
          matches: { roadmap: [{ pageIndex: 1, regionIndex: 1, context: ['Roadmap'] }] },
        }
      },
    }
    const searching = searchLucidMcp(client, {
      query: 'roadmap',
      limit: 10,
      scopes: [],
      native: { provider: 'lucid', query: 'roadmap', project: ID },
    })
    await flushMacrotask()
    expect(started).toEqual(['lucid_search_document', 'lucid_get_document_metadata'])
    answers.resolve()
    expect((await searching).documents.map((document) => document.content)).toEqual([
      'Page 1, region 1: Roadmap',
    ])
  })

  it('reports unreadable document metadata even when the document search also fails', async () => {
    const client: ManagedSearchMcpClient = {
      async call(name) {
        if (name === 'lucid_get_document_metadata') return { ...metadataRow, trashed: true }
        throw new NativeSearchError('rate_limited', 'Provider rate limit reached.', 30)
      },
    }
    await expect(
      searchLucidMcp(client, {
        query: 'roadmap',
        limit: 10,
        scopes: [],
        native: { provider: 'lucid', query: 'roadmap', project: ID },
      })
    ).rejects.toThrow('no longer readable')
  })

  it('fails the search when no metadata read finished', async () => {
    await expect(
      searchLucidMcp(
        searchClient(SEARCH_IDS, () => aborted),
        { query: 'roadmap', limit: 10, scopes: [] }
      )
    ).rejects.toBe(aborted)
  })

  it('browses a folder on a connection whose tool list was still loading', async () => {
    let loaded = false
    const client: ManagedSearchMcpClient = {
      listed: async () => {
        loaded = true
      },
      hasTool: () => loaded,
      call: async () => ({ items: [] }),
    }
    await expect(
      searchLucidMcp(client, {
        query: '',
        scopes: [],
        limit: 10,
        native: { provider: 'lucid', query: '', browse: 'folder' },
      })
    ).resolves.toMatchObject({ documents: [] })
  })
})
