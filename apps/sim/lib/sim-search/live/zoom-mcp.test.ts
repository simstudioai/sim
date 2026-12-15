import { describe, expect, it } from 'vitest'
import { NativeSearchError } from '@/lib/sim-search/live/http'
import type { ManagedSearchMcpClient } from '@/lib/sim-search/live/managed-mcp'
import { readZoomMcp, searchZoomMcp } from '@/lib/sim-search/live/zoom-mcp'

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
const oversized = {
  meeting_summary: {
    has_permission: true,
    has_summary: true,
    summary_plain_text: 'x'.repeat(600 * 1024),
  },
}

describe('searchZoomMcp', () => {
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

  it('reports a provider rate limit instead of a partial page', async () => {
    const limited = new NativeSearchError('rate_limited', 'Zoom MCP request limit reached.')
    await expect(
      searchZoomMcp(
        zoomClient((id) => (id === IDS[1] ? limited : undefined)),
        INPUT
      )
    ).rejects.toBe(limited)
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
