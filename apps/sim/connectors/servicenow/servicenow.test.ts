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
  mockFetch.mockReset().mockImplementation(async () => jsonResponse({ result: [] }))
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

    await servicenowConnector.listDocuments('key', { ...KB_CONFIG, maxItems: '500' }, '100')
    const [secondPageUrl] = mockFetch.mock.calls[1]
    expect(new URL(secondPageUrl as string).searchParams.get('sysparm_offset')).toBe('100')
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
function serveTable(
  rows: FakeRow[],
  headers = (_page: FakeRow[]): Record<string, string> => ({
    'X-Total-Count': String(rows.length),
  })
) {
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
      { headers: headers(window) }
    )
  })
}

/** Runs a listing to its end the way the sync engine does. */
async function listAll(afterPage?: (page: number) => void, maxItems = '2000') {
  const syncContext: Record<string, unknown> = {}
  const listed = new Set<string>()
  let cursor: string | undefined
  let mayDelete = true
  for (let page = 0; page < 40; page++) {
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
    syncContext.listingState = list.listingState
    afterPage?.(page)
  }
  throw new Error('the listing never ended')
}

const visibleIds = (rows: FakeRow[]) =>
  new Set(rows.filter((row) => !row.hidden).map((row) => rowSysId(row.id)))

describe('servicenowConnector listing end', () => {
  it.each<[string, number, (id: number) => boolean]>([
    ['a few of the newest', 250, (id) => id < 3],
    ['a whole page in the middle', 350, (id) => id >= 100 && id < 200],
    ['the newest thousand', 1300, (id) => id < 1000],
    ['the oldest page', 250, (id) => id >= 150],
    ['all but one', 250, (id) => id !== 120],
    ['none', 200, () => false],
  ])('reads every record when the user cannot see %s', async (_name, count, hidden) => {
    const rows = fakeRows(count)
    for (const row of rows) row.hidden = hidden(row.id)
    serveTable(rows)

    const { listed, mayDelete } = await listAll()

    expect(listed).toEqual(visibleIds(rows))
    expect(mayDelete).toBe(true)
  })

  it('reads past a hidden page that a total without hidden rows calls the end', async () => {
    const rows = fakeRows(350)
    for (const row of rows) row.hidden = row.id === 5 || (row.id >= 200 && row.id < 300)
    serveTable(rows, () => ({ 'X-Total-Count': '249' }))

    const { listed } = await listAll()

    expect(listed).toEqual(visibleIds(rows))
  })

  it('can delete when every record was saved in the same second', async () => {
    serveTable(fakeRows(250).map((row) => ({ ...row, updatedOn: stamp(0) })))

    expect((await listAll()).mayDelete).toBe(true)
  })

  it('still lists a record saved in the second that more than a page shares', async () => {
    const rows = fakeRows(350)
    for (const row of rows.slice(0, 150)) row.updatedOn = stamp(1_000)
    serveTable(rows)

    const { listed, mayDelete } = await listAll((page) => {
      if (page !== 1) return
      const [edited] = rows.splice(300, 1)
      rows.splice(150, 0, { ...edited, updatedOn: stamp(1_000) })
    })

    expect(listed).toEqual(visibleIds(rows))
    expect(mayDelete).toBe(true)
  })

  it('ends but deletes nothing when the instance reports no total', async () => {
    const rows = fakeRows(150)
    serveTable(rows, () => ({}))

    const { listed, mayDelete } = await listAll()

    expect(listed.size).toBe(150)
    expect(mayDelete).toBe(false)
  })

  it('deletes nothing when records leaving the result set move others back a page', async () => {
    const rows = fakeRows(350)
    serveTable(rows)

    const { listed, mayDelete } = await listAll((page) => {
      if (page === 1) rows.splice(0, 5)
      if (page === 2) {
        rows.unshift(
          ...Array.from({ length: 5 }, (_, i) => ({ id: 900 + i, updatedOn: stamp(900) }))
        )
      }
    })

    expect(listed.has(rowSysId(200))).toBe(false)
    expect(mayDelete).toBe(false)
  })

  it('hands an older version a cursor it reads as the offset, and is safe to take back', async () => {
    serveTable(fakeRows(250))
    const first = await servicenowConnector.listDocuments('key', { ...KB_CONFIG }, undefined, {})

    /** How versions before this one parsed the cursor. They also drop `listingState`. */
    const olderOffset = Number(first.nextCursor)
    expect(olderOffset).toBe(100)

    const resumed = await servicenowConnector.listDocuments(
      'key',
      { ...KB_CONFIG },
      String(olderOffset + 100),
      {}
    )
    expect(resumed).toMatchObject({ hasMore: false, reconciliationSafe: false })
  })

  it('records a page it cannot vouch for, in case an older version finishes the listing', async () => {
    serveTable(fakeRows(350))

    const list = await servicenowConnector.listDocuments('key', { ...KB_CONFIG }, '100', {})

    expect(list).toMatchObject({ hasMore: true, reconciliationSafe: false })
  })

  it('ends but deletes nothing when the total only counts the page', async () => {
    serveTable(fakeRows(230), (page) => ({ 'X-Total-Count': String(page.length) }))

    const { listed, mayDelete } = await listAll()

    expect(listed.size).toBe(230)
    expect(mayDelete).toBe(false)
  })

  it.each([
    ['deletes nothing when the item cap cuts the listing short', 300, false],
    ['can delete when the listing ends exactly at the item cap', 200, true],
  ])('%s', async (_name, count, safe) => {
    const rows = fakeRows(count)
    rows[5].hidden = true
    serveTable(rows)

    expect((await listAll(undefined, '200')).mayDelete).toBe(safe)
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

  it('still lists a record whose edit pushes a hidden one onto its page', async () => {
    const rows = fakeRows(150)
    for (const row of rows) row.hidden = row.id >= 99 && row.id !== 120
    serveTable(rows)

    const { listed } = await listAll((page) => {
      if (page !== 0) return
      const [edited] = rows.splice(120, 1)
      rows.unshift({ ...edited, updatedOn: stamp(10_000) })
    })

    expect(listed.has(rowSysId(120))).toBe(true)
  })

  it('deletes nothing when the reread cannot reach back to where it started', async () => {
    const rows = fakeRows(300)
    serveTable(rows)

    const { mayDelete } = await listAll((page) => {
      if (page === 0) for (const row of rows) row.updatedOn = stamp(10_000)
    })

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

  it('decodes character references in plain text', async () => {
    mockFetch.mockResolvedValueOnce(
      jsonResponse({
        result: [{ sys_id: field(SYS_ID_A), close_notes: field('AT&amp;T &lt;jo@acme.com&gt;') }],
      })
    )

    const { documents } = await servicenowConnector.listDocuments('key', {
      ...KB_CONFIG,
      contentType: 'incident',
    })

    expect(documents[0].content).toContain('Close Notes: AT&T <jo@acme.com>')
  })
})

describe('servicenowConnector.getDocument', () => {
  it('rejects a malformed sys_id without issuing a request', async () => {
    const doc = await servicenowConnector.getDocument('key', { ...KB_CONFIG }, '../../secrets')

    expect(doc).toBeNull()
    expect(mockFetch).not.toHaveBeenCalled()
  })
})
