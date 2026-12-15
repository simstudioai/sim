import { sleep } from '@sim/utils/helpers'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { readAirtable, searchAirtable } from '@/lib/sim-search/live/airtable'
import { NativeSearchError } from '@/lib/sim-search/live/http'
import type { NativeClient, NativeSearchInput } from '@/lib/sim-search/live/types'

const BASE = 'appAAAAAAAAAAAAAA'
const OTHER_BASE = 'appBBBBBBBBBBBBBB'
const TABLE = 'tblAAAAAAAAAAAAAA'
const RECORD = 'recAAAAAAAAAAAAAA'
const NAME_FIELD = 'fldAAAAAAAAAAAAAA'
const input: NativeSearchInput = { query: 'renewal', limit: 10, scopes: [] }

const tableId = (index: number) => `tbl${String(index).padStart(14, '0')}`

function table(id: string, fields = [{ id: NAME_FIELD, name: 'Name', type: 'singleLineText' }]) {
  return { id, name: `Table ${id}`, primaryFieldId: NAME_FIELD, fields }
}

const record = { id: RECORD, createdTime: '2026-01-01T00:00:00.000Z', fields: { Name: 'Acme' } }

type Options = Parameters<NativeClient['json']>[1]
type Call = [string, Options]

/** An Airtable API double answering by path; every call is recorded. */
function airtable(routes: (path: string, options: Options) => unknown) {
  const calls: Call[] = []
  const client: NativeClient = {
    json: async (path, options) => {
      calls.push([path, options])
      const response = await routes(path, options)
      if (response instanceof Error) throw response
      return response
    },
    bytes: async () => {
      throw new Error('Unexpected binary request')
    },
    text: async () => {
      throw new Error('Unexpected text request')
    },
  }
  return { client, calls }
}

interface ListRecordsBody {
  filterByFormula: string
  fields: string[]
  pageSize: number
  offset?: string
}

const bodies = (calls: Call[]): ListRecordsBody[] =>
  calls.flatMap(([, options]) => (options?.body ? [options.body as ListRecordsBody] : []))

const literals = (formula: string) =>
  [...formula.matchAll(/FIND\("([^"]*)"/g)].map(([, term]) => term)

/** Mirrors http.ts, which reports 401 and 403 as reconnect before Airtable's own mapping. */
const httpError = (httpStatus: number) =>
  new NativeSearchError(
    httpStatus === 429
      ? 'rate_limited'
      : httpStatus === 401 || httpStatus === 403
        ? 'reconnect'
        : 'unavailable',
    'generic provider message',
    undefined,
    httpStatus
  )

const tableScope = { provider: 'airtable' as const, project: `${BASE}/${TABLE}` }

/**
 * Failure modes: formula injection or operator text through the query, caps and failed bases
 * reported as complete coverage, malformed scope IDs, missing grants, rate-limit bursts against one
 * base, a read returning another record, Airtable HTTP failures, and expiring attachment URLs.
 */
describe('Airtable live search boundary', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('matches quoted and operator queries as plain words without formula quotes', async () => {
    const { client, calls } = airtable((path) =>
      path.endsWith('/tables')
        ? {
            tables: [
              table(TABLE, [
                { id: NAME_FIELD, name: 'Notes} & "x', type: 'multilineText' },
                { id: 'fldBBBBBBBBBBBBBB', name: 'Count', type: 'number' },
              ]),
            ],
          }
        : { records: [] }
    )
    await searchAirtable(client, {
      ...input,
      native: {
        ...tableScope,
        query: '"Acme renewal" OR (Globex | acme) -draft AND NOT beta foo"bar\\',
      },
    })
    const filterByFormula = bodies(calls)[0]?.filterByFormula ?? ''
    expect(literals(filterByFormula).sort()).toEqual(['acme', 'bar', 'foo', 'globex', 'renewal'])
    expect(filterByFormula).not.toMatch(/draft|beta/)
    expect(filterByFormula).toContain(`LOWER({${NAME_FIELD}}&"")`)
    expect(filterByFormula).not.toContain('fldBBBBBBBBBBBBBB')
    expect(filterByFormula).not.toContain('\\')
  })

  it('asks only for the searched fields and the primary field', async () => {
    const autonumber = 'fldCCCCCCCCCCCCCC'
    const { client, calls } = airtable((path) =>
      path.endsWith('/tables')
        ? {
            tables: [
              {
                ...table(TABLE, [
                  { id: autonumber, name: 'ID', type: 'autoNumber' },
                  { id: NAME_FIELD, name: 'Notes', type: 'multilineText' },
                  { id: 'fldDDDDDDDDDDDDDD', name: 'Photo', type: 'multipleAttachments' },
                ]),
                primaryFieldId: autonumber,
              },
            ],
          }
        : { records: [] }
    )
    await searchAirtable(client, { ...input, native: { ...tableScope, query: 'acme' } })
    expect(bodies(calls)[0]?.fields).toEqual([NAME_FIELD, autonumber])
  })

  it('reports query words beyond the cap as partial', async () => {
    const { client, calls } = airtable((path) =>
      path.endsWith('/tables') ? { tables: [table(TABLE)] } : { records: [] }
    )
    const page = await searchAirtable(client, {
      ...input,
      native: { ...tableScope, query: 'one two three four five six seven eight' },
    })
    expect(literals(bodies(calls)[0]?.filterByFormula ?? '')).toHaveLength(6)
    expect(page.partial).toBe(true)
    expect(page.message).toContain('Only the first 6 query words')
  })

  it('reports skipped bases and tables and per-table overflow as partial without a cursor', async () => {
    const bases = [
      { id: 'appNONENONENONENO', permissionLevel: 'none' },
      ...Array.from({ length: 8 }, (_, index) => ({
        id: `app${String(index).repeat(14)}`,
        permissionLevel: 'read',
      })),
    ]
    const { client, calls } = airtable((path) => {
      if (path === '/v0/meta/bases') return { bases }
      if (path.endsWith('/tables'))
        return { tables: Array.from({ length: 5 }, (_, index) => table(tableId(index))) }
      return { records: [record], offset: 'more' }
    })
    const page = await searchAirtable(client, input)
    expect(calls).toHaveLength(1 + 7 + 7 * 3)
    expect(calls.some(([path]) => path.includes('7'.repeat(14)))).toBe(false)
    expect(calls.some(([path]) => path.includes('appNONENONENONENO'))).toBe(false)
    expect(page).toMatchObject({ partial: true, hasMore: true })
    expect(page.nextCursor).toBeUndefined()
    expect(page.documents).toHaveLength(10)
    expect(page.message).toContain('Only the first 7 readable bases were searched.')
    expect(page.message).toContain('Only 3 of 5 tables')
  })

  it('gives the tables of fewer bases the requests more bases would use, up to 10 per base', async () => {
    const { client, calls } = airtable((path) => {
      if (path === '/v0/meta/bases')
        return {
          bases: [
            { id: BASE, permissionLevel: 'read' },
            { id: OTHER_BASE, permissionLevel: 'read' },
          ],
        }
      if (path.endsWith('/tables'))
        return { tables: Array.from({ length: 15 }, (_, index) => table(tableId(index))) }
      return { records: [] }
    })
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const search = searchAirtable(client, input)
    await vi.runAllTimersAsync()
    const page = await search
    const searched = calls.filter(([path]) => path.endsWith('/listRecords')).map(([path]) => path)
    for (const base of [BASE, OTHER_BASE])
      expect(searched.filter((path) => path.startsWith(`/v0/${base}/`))).toHaveLength(10)
    expect(page.message).toContain(`Only 10 of 15 tables in base ${BASE} were searched.`)
  })

  it('keeps one base’s results when another base fails, and says so', async () => {
    const { client } = airtable((path) => {
      if (path === '/v0/meta/bases')
        return {
          bases: [
            { id: BASE, permissionLevel: 'edit' },
            { id: OTHER_BASE, permissionLevel: 'read' },
          ],
        }
      if (path.startsWith(`/v0/meta/bases/${OTHER_BASE}`)) return httpError(404)
      if (path.endsWith('/tables')) return { tables: [table(TABLE)] }
      return { records: [record] }
    })
    const page = await searchAirtable(client, input)
    expect(page.documents.map(({ id }) => id)).toEqual([RECORD])
    expect(page.partial).toBe(true)
    expect(page.message).toContain('could not find this base')
  })

  it('searches past tables without text fields and reports them as unsearched', async () => {
    const numeric = [{ id: NAME_FIELD, name: 'Count', type: 'number' }]
    const { client, calls } = airtable((path) => {
      if (path === '/v0/meta/bases') return { bases: [{ id: BASE, permissionLevel: 'read' }] }
      if (path.endsWith('/tables'))
        return {
          tables: [...[0, 1, 2].map((index) => table(tableId(index), numeric)), table(tableId(3))],
        }
      return { records: [] }
    })
    const page = await searchAirtable(client, input)
    expect(calls.filter(([path]) => path.endsWith('/listRecords')).map(([path]) => path)).toEqual([
      `/v0/${BASE}/${tableId(3)}/listRecords`,
    ])
    expect(page.partial).toBe(true)
    expect(page.message).toContain('3 tables in base')
  })

  it('fetches a base schema again after a failure that was not a rate limit', async () => {
    let schemaRequests = 0
    const { client } = airtable((path) => {
      if (!path.endsWith('/tables')) return { records: [record] }
      schemaRequests++
      return schemaRequests === 1 ? httpError(404) : { tables: [table(TABLE)] }
    })
    const search = { ...input, native: { ...tableScope, query: 'acme' } }
    await expect(searchAirtable(client, search)).rejects.toMatchObject({ status: 'unavailable' })
    expect((await searchAirtable(client, search)).documents.map(({ id }) => id)).toEqual([RECORD])
  })

  it('sends a table cursor as the offset with at most 100 records a page', async () => {
    const { client, calls } = airtable((path) =>
      path.endsWith('/tables') ? { tables: [table(TABLE)] } : { records: [record], offset: 'next' }
    )
    const page = await searchAirtable(client, {
      ...input,
      limit: 500,
      native: { ...tableScope, query: 'acme', cursor: 'itrPrevious/recX' },
    })
    expect(bodies(calls)).toMatchObject([{ offset: 'itrPrevious/recX', pageSize: 100 }])
    expect(page).toMatchObject({ nextCursor: 'next', hasMore: true })
  })

  it.each([
    ['an expired cursor', 'itrOld', 'cursor expired'],
    ['a first page', undefined, 'rejected the search for'],
  ])('explains a 422 on %s', async (_, cursor, message) => {
    const { client } = airtable((path) =>
      path.endsWith('/tables') ? { tables: [table(TABLE)] } : httpError(422)
    )
    await expect(
      searchAirtable(client, { ...input, native: { ...tableScope, query: 'acme', cursor } })
    ).rejects.toThrow(message)
  })

  it('asks to reconnect when listing bases is forbidden', async () => {
    const { client } = airtable(() => httpError(403))
    await expect(searchAirtable(client, input)).rejects.toMatchObject({ status: 'reconnect' })
  })

  it('asks to reconnect before any request when the grant lacks a read scope', async () => {
    const { client, calls } = airtable(() => ({}))
    await expect(
      searchAirtable(client, { ...input, scopes: ['data.records:read'] })
    ).rejects.toMatchObject({ status: 'reconnect' })
    expect(calls).toEqual([])
  })

  it('keeps concurrent searches of one base within 4 requests a second', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const starts: number[] = []
    const { client } = airtable(async (path) => {
      starts.push(Date.now())
      await sleep(100)
      return path.endsWith('/tables')
        ? { tables: Array.from({ length: 12 }, (_, index) => table(tableId(index))) }
        : { records: [] }
    })
    const searches = Promise.all(
      ['acme', 'globex'].map((query) =>
        searchAirtable(client, { ...input, native: { provider: 'airtable', query, project: BASE } })
      )
    )
    await vi.runAllTimersAsync()
    await searches
    expect(starts).toHaveLength(1 + 2 * 10)
    for (const start of starts)
      expect(
        starts.filter((other) => other >= start && other < start + 1000).length
      ).toBeLessThanOrEqual(4)
  })

  it('splits one base’s table searches between a search’s queries so they fit its deadline', async () => {
    const { client, calls } = airtable((path) =>
      path.endsWith('/tables')
        ? { tables: Array.from({ length: 15 }, (_, index) => table(tableId(index))) }
        : { records: [] }
    )
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const searches = Promise.all(
      ['acme', 'globex', 'initech', 'umbrella'].map((query) =>
        searchAirtable(client, { ...input, native: { provider: 'airtable', query, project: BASE } })
      )
    )
    await vi.runAllTimersAsync()
    const pages = await searches
    expect(calls.filter(([path]) => path.endsWith('/listRecords'))).toHaveLength(24)
    const counts = pages.map((page) =>
      Number(/Only (\d+) of 15 tables/.exec(page.message ?? '')?.[1])
    )
    expect(counts.sort((a, b) => a - b)).toEqual([0, 4, 10, 10])
    expect(
      pages.filter((page) => page.message?.includes('Other queries in this search'))
    ).toHaveLength(2)
  })

  it('sends nothing more to a base after it answers 429', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { client, calls } = airtable(async (path) => {
      if (path.endsWith('/tables'))
        return { tables: Array.from({ length: 12 }, (_, index) => table(tableId(index))) }
      await sleep(100)
      return httpError(429)
    })
    const search = searchAirtable(client, {
      ...input,
      native: { provider: 'airtable', query: 'acme', project: BASE },
    }).catch((error: unknown) => error)
    await vi.runAllTimersAsync()
    expect(await search).toMatchObject({ status: 'rate_limited', retryAfterSeconds: 30 })
    expect(bodies(calls).length).toBeLessThanOrEqual(3)
  })

  it.each([
    ['a base name', 'Sales CRM'],
    ['a table without its base', TABLE],
    ['a path past the table', `${BASE}/${TABLE}/${RECORD}`],
    ['an ID of the wrong length', 'appSHORT'],
  ])('rejects %s as project scope before any request', async (_, project) => {
    const { client, calls } = airtable(() => ({}))
    await expect(
      searchAirtable(client, { ...input, native: { provider: 'airtable', query: 'x', project } })
    ).rejects.toMatchObject({ status: 'unavailable' })
    expect(calls).toEqual([])
  })

  it('refuses a cursor unless the search names one table', async () => {
    const { client, calls } = airtable(() => ({}))
    await expect(
      searchAirtable(client, {
        ...input,
        native: { provider: 'airtable', query: 'x', project: BASE, cursor: 'itr' },
      })
    ).rejects.toMatchObject({ status: 'unavailable' })
    expect(calls).toEqual([])
  })

  it('refuses date filters instead of returning undated records as matches', async () => {
    const { client, calls } = airtable(() => ({}))
    await expect(
      searchAirtable(client, { ...input, filters: { startDate: '2026-01-01T00:00:00Z' } })
    ).rejects.toMatchObject({ status: 'unavailable' })
    expect(calls).toEqual([])
  })

  it('does not return a different record than the reference names', async () => {
    const { client } = airtable((path) =>
      path.endsWith('/tables')
        ? { tables: [table(TABLE)] }
        : { id: 'recBBBBBBBBBBBBBB', fields: { Name: 'Other' } }
    )
    await expect(
      readAirtable(client, { id: RECORD, container: `${BASE}/${TABLE}` })
    ).rejects.toMatchObject({ status: 'unavailable' })
  })

  it.each([
    [401, 'reconnect'],
    [403, 'unavailable'],
    [404, 'unavailable'],
  ])('maps Airtable HTTP %i to %s', async (httpStatus, status) => {
    const { client } = airtable(() => httpError(httpStatus))
    const error = await readAirtable(client, { id: RECORD, container: `${BASE}/${TABLE}` }).catch(
      (caught: unknown) => caught
    )
    expect(error).toMatchObject({ status, httpStatus })
    expect((error as Error).message).toContain('Airtable')
  })

  it('cancels a read queued behind its base’s per-second window', async () => {
    vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
    const { client, calls } = airtable((path) =>
      path.endsWith('/tables') ? { tables: [table(TABLE)] } : { id: RECORD, fields: {} }
    )
    const reference = { id: RECORD, container: `${BASE}/${TABLE}` }
    const controller = new AbortController()
    const reads = [
      ...Array.from({ length: 4 }, () => readAirtable(client, reference)),
      readAirtable(client, reference, { signal: controller.signal }).catch(
        (error: unknown) => error
      ),
    ]
    await vi.advanceTimersByTimeAsync(10)
    expect(calls).toHaveLength(4)
    controller.abort()
    await vi.runAllTimersAsync()
    const results = await Promise.all(reads)
    expect(results[4]).toBeInstanceOf(Error)
    expect(calls).toHaveLength(5)
  })

  it('rejects a table search when the base no longer has that table', async () => {
    const { client, calls } = airtable(() => ({ tables: [table('tblBBBBBBBBBBBBBB')] }))
    await expect(
      searchAirtable(client, { ...input, native: { ...tableScope, query: 'acme' } })
    ).rejects.toThrow('could not find this table')
    expect(bodies(calls)).toEqual([])
  })

  it('passes Sim’s own outbound throttle through without blocking the base', async () => {
    const throttle = new NativeSearchError(
      'rate_limited',
      'The connection is busy. Try again shortly.',
      5,
      undefined,
      'outbound_admission'
    )
    let listRequests = 0
    const { client } = airtable((path) => {
      if (path.endsWith('/tables')) return { tables: [table(TABLE)] }
      return ++listRequests === 1 ? throttle : { records: [record] }
    })
    const search = { ...input, native: { ...tableScope, query: 'acme' } }
    await expect(searchAirtable(client, search)).rejects.toBe(throttle)
    expect((await searchAirtable(client, search)).documents.map(({ id }) => id)).toEqual([RECORD])
  })

  it('leaves expiring attachment URLs out of a read', async () => {
    const signed = 'https://v5.airtableusercontent.com/v3/u/signed-expiring'
    const { client } = airtable((path) =>
      path.endsWith('/tables')
        ? { tables: [table(TABLE)] }
        : {
            id: RECORD,
            createdTime: '2026-01-01T00:00:00.000Z',
            fields: {
              Name: 'Acme renewal',
              Files: [
                {
                  id: 'attA',
                  url: signed,
                  filename: 'contract.pdf',
                  thumbnails: { large: { url: `${signed}/thumb` } },
                },
              ],
            },
          }
    )
    const document = await readAirtable(client, { id: RECORD, container: `${BASE}/${TABLE}` })
    expect(document.content).not.toContain('airtableusercontent')
  })
})
