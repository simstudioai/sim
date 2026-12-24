import { getMockLogger } from '@sim/testing/mocks/logger.mock'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NativeSearchError } from '@/lib/knowledge/live/http'
import type { ManagedSearchMcpClient } from '@/lib/knowledge/live/managed-mcp'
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

  it('logs only allowed key names of the search response, never its values', async () => {
    const marker = 'privatemarker'
    const numericKey = '85123456789'
    const categories = ['scheduled_upcoming', 'history', marker, 'history']
    const rows = categories.map((category, index) => ({
      meeting_uuid: IDS[index % IDS.length],
      meeting_category: category,
      topic: `${marker} topic`,
      host_email: `${marker}@example.com`,
      deep_url: `https://zoom.us/meeting/${marker}`,
      join_url: `https://zoom.us/j/1?pwd=${marker}`,
      [numericKey]: marker,
      // A lowercase key that is data, and an optional link on a single row.
      ...(index ? {} : { [marker]: marker, recording_url: 'https://zoom.us/rec/share/x' }),
    }))
    const client: ManagedSearchMcpClient = {
      async call(name, args) {
        if (name === 'search_meetings')
          return {
            meetings: rows,
            next_page_token: marker,
            [marker]: marker,
            [numericKey]: marker,
          }
        return assetsFor(String(args.meetingId))
      },
    }
    await withSearchDiagnostics({}, () =>
      withSearchProviderDiagnostics({ provider: 'zoom' }, () =>
        searchZoomMcp(client, INPUT).catch(() => undefined)
      )
    )
    const logs = getMockLogger('KnowledgeSearchDiagnostics')
    expect(logs.info).toHaveBeenCalledWith(
      'Live search provider completed',
      expect.objectContaining({
        responseShapes: [
          {
            envelopeKeys: ['meetings', 'next_page_token'],
            rowCount: 4,
            rowKeys: [
              'deep_url',
              'host_email',
              'join_url',
              'meeting_category',
              'meeting_uuid',
              'recording_url',
              'topic',
            ],
            droppedKeyCount: 4,
            linkKeys: { deep_url: true, join_url: false, recording_url: true },
            knownCategories: { history: true, scheduled_upcoming: true, schedule_expired: false },
            otherCategoryCount: 1,
          },
        ],
      })
    )
    const logged = JSON.stringify(
      Object.values(logs).flatMap((method) => (vi.isMockFunction(method) ? method.mock.calls : []))
    ).toLowerCase()
    expect(logged).not.toContain(marker)
    expect(logged).not.toContain(numericKey)
  })

  it('logs the row keys of a page that lists its meetings under another field', async () => {
    const client: ManagedSearchMcpClient = {
      async call() {
        return { items: [{ meeting_uuid: IDS[0], topic: 'private' }] }
      },
    }
    await withSearchDiagnostics({}, () =>
      withSearchProviderDiagnostics({ provider: 'zoom' }, () =>
        searchZoomMcp(client, INPUT).catch(() => undefined)
      )
    )
    expect(getMockLogger('KnowledgeSearchDiagnostics').info).toHaveBeenCalledWith(
      'Live search provider completed',
      expect.objectContaining({
        responseShapes: [
          expect.objectContaining({
            envelopeKeys: ['items'],
            rowCount: 1,
            rowKeys: ['meeting_uuid', 'topic'],
          }),
        ],
      })
    )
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
