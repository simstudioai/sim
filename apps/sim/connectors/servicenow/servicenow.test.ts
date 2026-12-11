import { jsonResponse } from '@sim/testing'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { servicenowConnector, shouldIngestKBArticle } from '@/connectors/servicenow/servicenow'

const INSTANCE_URL = 'https://acme.service-now.com'
const SYS_ID_A = 'a'.repeat(32)
const SYS_ID_B = 'b'.repeat(32)

const KB_CONFIG = {
  instanceUrl: INSTANCE_URL,
  username: 'svc',
  contentType: 'kb_knowledge',
} as const

/**
 * Wraps a value the way `sysparm_display_value=all` does. Under `all` the Table
 * API returns EVERY column — `sys_id` included — as `{ display_value, value }`,
 * so fixtures must use this shape to exercise the real listing path.
 */
function field(value: string): { display_value: string; value: string } {
  return { display_value: value, value }
}

/** Builds a `kb_knowledge` row in the `sysparm_display_value=all` wire shape. */
function kbRecord(sysId: string, workflowState?: string): Record<string, unknown> {
  return {
    sys_id: field(sysId),
    ...(workflowState === undefined ? {} : { workflow_state: field(workflowState) }),
    short_description: field(`Article ${sysId.slice(0, 4)}`),
    text: field(`Body of ${sysId.slice(0, 4)}`),
  }
}

const mockFetch = vi.fn()

beforeEach(() => {
  mockFetch.mockReset()
  vi.stubGlobal('fetch', mockFetch)
})

/** Reads the URL passed to the single fetch call as a parsed URL. */
function lastRequestUrl(): URL {
  const [url] = mockFetch.mock.calls[mockFetch.mock.calls.length - 1]
  return new URL(url as string)
}

describe('shouldIngestKBArticle', () => {
  it.concurrent('excludes retired articles', () => {
    expect(shouldIngestKBArticle({ sys_id: 'a', workflow_state: 'retired' })).toBe(false)
  })

  it.concurrent('keeps outdated articles, which may be the latest version past valid_to', () => {
    expect(shouldIngestKBArticle({ sys_id: 'a', workflow_state: 'outdated' })).toBe(true)
  })

  it.concurrent('fails open when workflow_state is missing, empty or not a string', () => {
    expect(shouldIngestKBArticle({ sys_id: 'a' })).toBe(true)
    expect(shouldIngestKBArticle({ sys_id: 'a', workflow_state: '' })).toBe(true)
    expect(shouldIngestKBArticle({ sys_id: 'a', workflow_state: '   ' })).toBe(true)
    expect(shouldIngestKBArticle({ sys_id: 'a', workflow_state: null })).toBe(true)
    expect(shouldIngestKBArticle({ sys_id: 'a', workflow_state: 42 })).toBe(true)
    expect(shouldIngestKBArticle({ sys_id: 'a', workflow_state: {} })).toBe(true)
  })

  it.concurrent('applies no implicit filter once the user selects a state explicitly', () => {
    for (const selection of ['all', 'retired', 'outdated', 'published', 'draft', 'review']) {
      expect(shouldIngestKBArticle({ sys_id: 'a', workflow_state: 'retired' }, selection)).toBe(
        true
      )
    }
  })
})

describe('servicenowConnector.listDocuments', () => {
  it('skips records whose sys_id object carries no usable value', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        result: [
          { ...kbRecord(SYS_ID_A, 'published'), sys_id: { display_value: null, value: '' } },
          kbRecord(SYS_ID_B, 'published'),
        ],
      })
    )

    const list = await servicenowConnector.listDocuments('key', { ...KB_CONFIG })

    expect(list.documents.map((doc) => doc.externalId)).toEqual([SYS_ID_B])
  })

  it('leaves incidents unfiltered even when workflowState is set', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        result: [
          {
            sys_id: field(SYS_ID_A),
            number: field('INC001'),
            short_description: field('Down'),
            state: { display_value: 'Closed', value: '7' },
          },
          {
            sys_id: field(SYS_ID_B),
            number: field('INC002'),
            short_description: field('Up'),
            workflow_state: field('retired'),
          },
        ],
      })
    )

    const list = await servicenowConnector.listDocuments('key', {
      instanceUrl: INSTANCE_URL,
      username: 'svc',
      contentType: 'incident',
      workflowState: 'published',
    })

    expect(list.documents.map((doc) => doc.externalId)).toEqual([SYS_ID_A, SYS_ID_B])
    expect(lastRequestUrl().pathname).toBe('/api/now/table/incident')
  })

  it('keeps paging when a full page is filtered away entirely', async () => {
    const fullPage = Array.from({ length: 100 }, (_, index) =>
      kbRecord(index.toString(16).padStart(32, '0'), 'retired')
    )
    mockFetch.mockResolvedValueOnce(jsonResponse({ result: fullPage }))

    const list = await servicenowConnector.listDocuments('key', { ...KB_CONFIG, maxItems: '500' })

    expect(list.documents).toEqual([])
    expect(list.hasMore).toBe(true)
    expect(list.nextCursor).toBe('100')
  })

  it('derives the cursor from the API result count, not the filtered document count', async () => {
    const page = Array.from({ length: 100 }, (_, index) =>
      kbRecord(index.toString(16).padStart(32, '0'), index === 0 ? 'published' : 'retired')
    )
    mockFetch.mockResolvedValueOnce(jsonResponse({ result: page }))

    const list = await servicenowConnector.listDocuments('key', {
      ...KB_CONFIG,
      maxItems: '500',
    })

    expect(list.documents).toHaveLength(1)
    expect(list.nextCursor).toBe('100')

    mockFetch.mockResolvedValueOnce(jsonResponse({ result: [] }))
    await servicenowConnector.listDocuments('key', { ...KB_CONFIG, maxItems: '500' }, '100')
    expect(lastRequestUrl().searchParams.get('sysparm_offset')).toBe('100')
  })
})

/** One row of the fake instance, newest update first as the connector orders its listing. */
interface FakeRow {
  id: number
  updatedOn: string
  hidden?: boolean
}

function stamp(secondsAfterStart: number): string {
  return new Date(Date.UTC(2026, 0, 1) + secondsAfterStart * 1000)
    .toISOString()
    .slice(0, 19)
    .replace('T', ' ')
}

/** `count` rows, the newest first, each updated a second after the next. */
function fakeRows(count: number): FakeRow[] {
  return Array.from({ length: count }, (_, id) => ({ id, updatedOn: stamp(count - id) }))
}

const rowSysId = (id: number) => id.toString(16).padStart(32, '0')

/**
 * Serves `rows` the way the Table API documents: the limit and offset select a
 * window first, and rows the user cannot read are then left out of it.
 */
function serveTable(rows: FakeRow[], headers?: (rowCount: number) => Record<string, string>) {
  mockFetch.mockImplementation(async (input: string) => {
    const params = new URL(input).searchParams
    const offset = Number(params.get('sysparm_offset'))
    const window = rows.slice(offset, offset + Number(params.get('sysparm_limit')))
    return jsonResponse(
      {
        result: window
          .filter((row) => !row.hidden)
          .map((row) => ({
            ...kbRecord(rowSysId(row.id), 'published'),
            sys_updated_on: field(row.updatedOn),
          })),
      },
      { headers: headers ? headers(rows.length) : { 'X-Total-Count': String(rows.length) } }
    )
  })
}

/** Runs a listing to its end the way the sync engine does. */
async function listAll(afterPage?: (page: number) => void, maxItems = '1000') {
  const syncContext: Record<string, unknown> = {}
  const listed = new Set<string>()
  let cursor: string | undefined
  let mayDelete = true
  for (let page = 0; page < 15; page++) {
    const list = await servicenowConnector.listDocuments(
      'key',
      { ...KB_CONFIG, maxItems },
      cursor,
      syncContext
    )
    for (const doc of list.documents) listed.add(doc.externalId)
    if (list.reconciliationSafe === false || syncContext.listingCapped) mayDelete = false
    if (!list.hasMore) return { listed, mayDelete }
    cursor = list.nextCursor
    afterPage?.(page)
  }
  throw new Error('the listing never ended')
}

describe('servicenowConnector listing end', () => {
  it('reads past short and empty pages of rows the user cannot see', async () => {
    const rows = fakeRows(350)
    for (const row of rows) row.hidden = row.id < 3 || (row.id >= 100 && row.id < 200)
    serveTable(rows)

    const { listed, mayDelete } = await listAll()

    expect(listed).toEqual(new Set(rows.filter((r) => !r.hidden).map((r) => rowSysId(r.id))))
    expect(mayDelete).toBe(true)
  })

  it.each<[string, (rowCount: number) => Record<string, string>]>([
    ['no total', () => ({})],
    [
      'a next page',
      (rowCount) => ({ 'X-Total-Count': String(rowCount), Link: '<https://x/>;rel="next"' }),
    ],
  ])('ends but deletes nothing when the instance reports %s', async (_name, headers) => {
    const rows = fakeRows(150)
    rows[3].hidden = true
    serveTable(rows, headers)

    const { listed, mayDelete } = await listAll()

    expect(listed.size).toBe(149)
    expect(mayDelete).toBe(false)
  })

  it('deletes nothing when rows leave the result set while it is read', async () => {
    const rows = fakeRows(250)
    serveTable(rows)

    const { listed, mayDelete } = await listAll((page) => {
      if (page === 0) rows.splice(0, 5)
      if (page === 1) {
        rows.unshift(
          ...Array.from({ length: 5 }, (_, i) => ({ id: 900 + i, updatedOn: stamp(900) }))
        )
      }
    })

    expect(listed.has(rowSysId(102))).toBe(false)
    expect(mayDelete).toBe(false)
  })

  it('treats a total that only counts the page as no proof the cap was not hit', async () => {
    serveTable(fakeRows(300), () => ({ 'X-Total-Count': '100' }))

    const { mayDelete } = await listAll(undefined, '200')

    expect(mayDelete).toBe(false)
  })

  it('treats a short page at the item cap as truncated', async () => {
    const rows = fakeRows(300)
    rows[5].hidden = true
    serveTable(rows)

    const { mayDelete } = await listAll(undefined, '200')

    expect(mayDelete).toBe(false)
  })

  it('still lists a record edited before its page was reached', async () => {
    const rows = fakeRows(250)
    serveTable(rows)

    const { listed, mayDelete } = await listAll((page) => {
      if (page !== 0) return
      const [edited] = rows.splice(220, 1)
      rows.unshift({ ...edited, updatedOn: stamp(10_000) })
    })

    expect(listed.size).toBe(250)
    expect(mayDelete).toBe(true)
  })

  it('deletes nothing when more records were edited than the newest page holds', async () => {
    const rows = fakeRows(500)
    serveTable(rows)

    const { listed, mayDelete } = await listAll((page) => {
      if (page > 1) return
      const edited = rows.splice(440, 60)
      rows.unshift(...edited.map((row) => ({ ...row, updatedOn: stamp(10_000 + page) })))
    })

    expect(listed.size).toBe(480)
    expect(mayDelete).toBe(false)
  })
})

describe('incident content', () => {
  it('keeps email addresses and line breaks in plain text', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        result: [
          { sys_id: field(SYS_ID_A), description: field('From Jo <jo@acme.com>\nStep 1\nStep 2') },
        ],
      })
    )

    const { documents } = await servicenowConnector.listDocuments('key', {
      ...KB_CONFIG,
      contentType: 'incident',
    })

    expect(documents[0].content).toContain('From Jo <jo@acme.com>\nStep 1\nStep 2')
  })
})

describe('servicenowConnector.getDocument', () => {
  it('rejects a malformed sys_id without issuing a request', async () => {
    const doc = await servicenowConnector.getDocument('key', { ...KB_CONFIG }, '../../secrets')

    expect(doc).toBeNull()
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
