import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { matchesSourceDates } from '@/lib/knowledge/live/dates'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import type { ManagedSearchMcpClient } from '@/lib/knowledge/live/managed-mcp'
import type { NativePage } from '@/lib/knowledge/live/types'
import { readZoomMcp, searchZoomMcp } from '@/lib/knowledge/live/zoom-mcp'
import {
  withSearchDiagnostics,
  withSearchProviderDiagnostics,
} from '@/lib/knowledge/search/diagnostics'

const IDS = ['fixtureMeetingAAA1', 'fixtureMeetingBBB2', 'fixtureMeetingCCC3']

function assetsFor(id: string, extra: Record<string, unknown> = {}) {
  return {
    meeting_uuid: id,
    meeting_category: 'history',
    topic: `Meeting ${id}`,
    start_time: '2026-11-01T12:00:00Z',
    deep_url: 'https://zoom.us/meeting/insights/fixture',
    ...extra,
  }
}

/** `outcome` decides each meeting's asset read: an error to reject with, or extra asset fields. */
function zoomClient(
  outcome: (id: string) => Error | Record<string, unknown> | undefined,
  nextPageToken?: string
) {
  const client: ManagedSearchMcpClient = {
    async call(name, args) {
      if (name === 'search_meetings')
        return {
          meetings: IDS.map((id) => ({ meeting_uuid: id, meeting_category: 'history' })),
          ...(nextPageToken ? { next_page_token: nextPageToken } : {}),
        }
      const id = String(args.meetingId)
      const result = outcome(id)
      if (result instanceof Error) throw result
      return assetsFor(id, result)
    },
  }
  return client
}

const INPUT = { query: 'roadmap', limit: 10, scopes: [] }
const aborted = new DOMException('The operation timed out.', 'TimeoutError')
const toolError = new NativeSearchError(
  'unavailable',
  'Zoom could not complete this read.',
  undefined,
  undefined,
  'mcp_tool_error'
)
const limited = new NativeSearchError('rate_limited', 'Zoom MCP request limit reached.')
const oversized = {
  meeting_summary: {
    has_permission: true,
    has_summary: true,
    summary_plain_text: 'x'.repeat(600 * 1024),
  },
}

describe('searchZoomMcp', () => {
  beforeEach(() => vi.useFakeTimers())
  afterEach(() => vi.useRealTimers())

  it('excludes a meeting whose asset read the provider refused and keeps the rest', async () => {
    const page = await searchZoomMcp(
      zoomClient((id) => (id === IDS[1] ? toolError : undefined), 'page-2'),
      INPUT
    )
    expect(page.documents.map((document) => document.id)).toEqual([IDS[0], IDS[2]])
    expect(page.partial).toBe(true)
    expect(page.nextCursor).toBe('page-2')
  })

  it('keeps the meetings already read when the deadline aborts an asset read', async () => {
    const page = await searchZoomMcp(
      zoomClient((id) => (id === IDS[0] ? aborted : undefined), 'page-2'),
      INPUT
    )
    expect(page.documents.map((document) => document.id)).toEqual([IDS[1], IDS[2]])
    expect(page.partial).toBe(true)
    // A continuation would skip the meeting the deadline cut off.
    expect(page.nextCursor).toBeUndefined()
    expect(page.hasMore).toBe(true)
  })

  it('lists a meeting whose assets exceed the read limit without a revision, so its read explains the limit', async () => {
    const client = zoomClient((id) => (id === IDS[2] ? oversized : undefined))
    const page = await searchZoomMcp(client, INPUT)
    expect(page.documents.map((document) => document.id)).toEqual(IDS)
    expect(page.documents[2]?.revision).toBeUndefined()
    expect(page.documents[0]?.revision).toMatch(/^[\da-f]{64}$/)
    await expect(readZoomMcp(client, IDS[2])).rejects.toThrow(/512 KiB/)
  })

  /** Refuses each meeting's first `refusals` asset reads, as a per-second limit does to a burst. */
  function limitedClient(refusals: Record<string, number>) {
    const reads: string[] = []
    const client = zoomClient((id) => {
      reads.push(id)
      const left = refusals[id] ?? 0
      refusals[id] = left - 1
      return left > 0 ? limited : undefined
    })
    return { client, reads }
  }

  it('waits out a per-second limit, then reads only the meetings it refused', async () => {
    const { client, reads } = limitedClient({ [IDS[1]]: 1, [IDS[2]]: 1 })
    const searching = searchZoomMcp(client, INPUT)
    await vi.advanceTimersByTimeAsync(999)
    expect(reads).toEqual(IDS)
    await vi.advanceTimersByTimeAsync(1)
    const page = await searching
    expect(page.documents.map((document) => document.id)).toEqual(IDS)
    expect(page.partial).toBe(false)
    expect(reads).toEqual([...IDS, IDS[1], IDS[2]])
  })

  it('lists the meetings read before a limit that persists, as an incomplete page', async () => {
    const { client, reads } = limitedClient({ [IDS[1]]: 9, [IDS[2]]: 9 })
    const searching = searchZoomMcp(client, INPUT)
    await vi.advanceTimersByTimeAsync(1000)
    const page = await searching
    expect(page.documents.map((document) => document.id)).toEqual([IDS[0]])
    expect(page).toMatchObject({ partial: true, hasMore: true })
    // One more refusal ends the search; it doesn't keep asking.
    expect(reads).toEqual([...IDS, IDS[1]])
  })

  it('reports the rate limit when Zoom allowed no asset read', async () => {
    const { client } = limitedClient({ [IDS[0]]: 9, [IDS[1]]: 9, [IDS[2]]: 9 })
    const searching = expect(searchZoomMcp(client, INPUT)).rejects.toBe(limited)
    await vi.advanceTimersByTimeAsync(1000)
    await searching
  })

  it('keeps what it read when the deadline passes during the pause', async () => {
    const { client, reads } = limitedClient({ [IDS[1]]: 1 })
    const deadline = new AbortController()
    const searching = searchZoomMcp(client, { ...INPUT, signal: deadline.signal })
    await vi.advanceTimersByTimeAsync(500)
    deadline.abort(aborted)
    const page = await searching
    expect(page.documents.map((document) => document.id)).toEqual([IDS[0], IDS[2]])
    expect(page.partial).toBe(true)
    expect(reads).toEqual(IDS)
  })

  it('fails at once when the connection changed during a burst that also hit the limit', async () => {
    const reconnect = new NativeSearchError('reconnect', 'Zoom connection changed.')
    const failures = new Map<string, Error>([
      [IDS[0], limited],
      [IDS[1], reconnect],
    ])
    const settled = vi.fn()
    searchZoomMcp(
      zoomClient((id) => failures.get(id)),
      INPUT
    ).catch(settled)
    await vi.advanceTimersByTimeAsync(0)
    expect(settled).toHaveBeenCalledExactlyOnceWith(reconnect)
  })

  it('fails the search when the account must reconnect after the pause', async () => {
    const reconnect = new NativeSearchError('reconnect', 'Zoom connection changed.')
    let refused = false
    const client = zoomClient((id) => {
      if (id !== IDS[1]) return undefined
      if (refused) return reconnect
      refused = true
      return limited
    })
    const searching = expect(searchZoomMcp(client, INPUT)).rejects.toBe(reconnect)
    await vi.advanceTimersByTimeAsync(1000)
    await searching
  })

  it('reports the provider error when it refused every asset read', async () => {
    await expect(
      searchZoomMcp(
        zoomClient(() => toolError),
        INPUT
      )
    ).rejects.toBe(toolError)
  })

  it('fails the search when no asset read finished', async () => {
    await expect(
      searchZoomMcp(
        zoomClient(() => aborted),
        INPUT
      )
    ).rejects.toBe(aborted)
  })
})

describe('searchZoomMcp date filters', () => {
  const DATES = { startDate: '2026-11-01T00:00:00Z', endDate: '2026-11-02T00:00:00Z' }
  const listedInDates = (page: NativePage) =>
    page.documents
      .filter((document) => matchesSourceDates(document, 'zoom', DATES))
      .map(({ id }) => id)

  /** Search rows and assets that report each meeting's start, as `search_meetings` rows do. */
  function datedClient(
    starts: Record<string, { row?: string; assets: string; refused?: boolean }>,
    rowExtra: Record<string, unknown> = {}
  ) {
    const reads: string[] = []
    const client: ManagedSearchMcpClient = {
      async call(name, args) {
        if (name === 'search_meetings')
          return {
            meetings: Object.entries(starts).map(([id, { row }]) => ({
              meeting_uuid: id,
              meeting_category: 'history',
              ...(row === undefined ? {} : { meeting_start_time: row }),
              ...rowExtra,
            })),
            next_page_token: 'page-2',
          }
        const id = String(args.meetingId)
        reads.push(id)
        if (starts[id]?.refused) throw toolError
        return assetsFor(id, { start_time: starts[id]?.assets })
      },
    }
    return { client, reads }
  }

  /** The search's page and the fixed event counts it reported on its provider summary. */
  async function searchWithSignals(client: ManagedSearchMcpClient) {
    const diagnostics = getMockLogger('KnowledgeSearchDiagnostics')
    diagnostics.info.mockClear()
    const page = await withSearchDiagnostics({ surface: 'copilot' }, () =>
      withSearchProviderDiagnostics({ provider: 'zoom' }, () =>
        searchZoomMcp(client, { ...INPUT, filters: DATES })
      )
    )
    const summary = diagnostics.info.mock.calls.find(
      ([message]) => message === 'Live search provider completed'
    )?.[1] as { signals?: Record<string, number> } | undefined
    return { page, signals: summary?.signals ?? {} }
  }

  it('counts the rows a start-date skip would drop but still reads every meeting', async () => {
    const [inside, before, after] = IDS
    const { client, reads } = datedClient({
      [inside]: { row: '2026-11-01T12:00:00Z', assets: '2026-11-01T12:00:00Z' },
      [before]: { row: '2026-10-20T12:00:00Z', assets: '2026-10-20T12:00:00Z' },
      [after]: { row: '2026-11-09T12:00:00Z', assets: '2026-11-09T12:00:00Z' },
    })
    const { page, signals } = await searchWithSignals(client)
    expect(reads).toEqual(IDS)
    expect(page.documents.map(({ id }) => id)).toEqual(IDS)
    expect(listedInDates(page)).toEqual([inside])
    expect(page).toMatchObject({ partial: false, nextCursor: 'page-2' })
    expect(signals).toMatchObject({
      'zoom.row_start_zoned': 3,
      'zoom.rows_would_skip': 2,
      'zoom.would_skip_checked': 2,
    })
    expect(signals['zoom.would_skip_in_window']).toBeUndefined()
  })

  it('counts a skip its assets prove wrong, such as a row carrying a series start', async () => {
    const [occurrence] = IDS
    const { client, reads } = datedClient({
      [occurrence]: { row: '2026-09-01T12:00:00Z', assets: '2026-11-01T12:00:00Z' },
    })
    const { page, signals } = await searchWithSignals(client)
    expect(reads).toEqual([occurrence])
    expect(listedInDates(page)).toEqual([occurrence])
    expect(signals).toMatchObject({
      'zoom.rows_would_skip': 1,
      'zoom.would_skip_checked': 1,
      'zoom.would_skip_in_window': 1,
      'zoom.row_start_mismatch': 1,
    })
  })

  it('leaves a skip unchecked when its meeting refuses the read', async () => {
    const [refused, inside] = IDS
    const { client } = datedClient({
      [refused]: { row: '2026-10-20T12:00:00Z', assets: '2026-11-01T12:00:00Z', refused: true },
      [inside]: { row: '2026-11-01T12:00:00Z', assets: '2026-11-01T12:00:00Z' },
    })
    const { page, signals } = await searchWithSignals(client)
    expect(listedInDates(page)).toEqual([inside])
    expect(signals['zoom.rows_would_skip']).toBe(1)
    expect(signals['zoom.would_skip_checked']).toBeUndefined()
  })

  it('would not skip a row under a day outside the dates or without an offset', async () => {
    const [nearEdge, unzoned, missing] = IDS
    const { client } = datedClient({
      [nearEdge]: { row: '2026-10-31T20:00:00Z', assets: '2026-11-01T09:00:00Z' },
      [unzoned]: { row: '2026-10-20T12:00:00', assets: '2026-11-01T10:00:00Z' },
      [missing]: { assets: '2026-11-01T11:00:00Z' },
    })
    const { page, signals } = await searchWithSignals(client)
    expect(listedInDates(page)).toEqual(IDS)
    expect(signals['zoom.row_start_zoned']).toBe(1)
    expect(signals['zoom.rows_would_skip']).toBeUndefined()
  })

  it('counts recurrence hint keys by presence only', async () => {
    const { client } = datedClient(
      { [IDS[0]]: { row: '2026-11-01T12:00:00Z', assets: '2026-11-01T12:00:00Z' } },
      { type: 8, occurrence_id: 'fixture-occurrence' }
    )
    const { signals } = await searchWithSignals(client)
    expect(signals).toMatchObject({ 'zoom.row_has_type': 1, 'zoom.row_has_occurrence_id': 1 })
    expect(signals['zoom.row_has_recurrence']).toBeUndefined()
  })
})

describe('readZoomMcp', () => {
  it('names the speaker of a transcript line when Zoom provides one', async () => {
    const line = { text: 'I will send it.', start: '00:01', end: '00:03' }
    const client = zoomClient(() => ({
      meeting_transcript: { transcript_items: [{ ...line, speaker: 'Fixture Speaker' }, line] },
    }))
    const document = await readZoomMcp(client, IDS[0])
    expect(document.content).toContain('[00:01 – 00:03] Fixture Speaker: I will send it.')
    expect(document.content).toContain('[00:01 – 00:03] I will send it.')
  })
})
