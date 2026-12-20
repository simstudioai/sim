/** @vitest-environment jsdom */

import { act } from 'react'
import { jsonResponse } from '@sim/testing/helpers/http'
import { setupGlobalFetchMock } from '@sim/testing/mocks/fetch.mock'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { TranscriptLine } from '@/lib/api/contracts/meetings'
import { MEETING_TRANSCRIPT_PAGE_SIZE } from '@/lib/meetings/constants'
import { useMeetingTranscript } from '@/hooks/queries/meetings'

const MINUTE_MS = 60_000

const line = (seq: number): TranscriptLine => ({
  seq,
  capture: 1,
  kind: 'speech',
  track: 'others',
  speakerLabel: null,
  speakerName: null,
  text: 'words',
  startMs: seq,
  endMs: seq,
})

/** The transcript as the server holds it. */
let stored: TranscriptLine[]
let status: 'recording' | 'processing' | 'ready'
let revision: number
let shown: TranscriptLine[]
let fetchMock = setupGlobalFetchMock()
let root: Root
let client: QueryClient
let transcript: ReturnType<typeof useMeetingTranscript>

function Transcript() {
  transcript = useMeetingTranscript('org-1', {
    id: '8f14e45f-ceea-467f-9b1c-2d6f3f1f0a11',
    status,
    endedAt: status === 'ready' ? new Date(0).toISOString() : null,
    transcriptUnavailable: null,
    transcriptRevision: revision,
  })
  shown = transcript.data?.pages.flatMap((page) => page.lines) ?? []
  return null
}

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

async function open() {
  root = createRoot(document.createElement('div'))
  client = new QueryClient()
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <Transcript />
        <Transcript />
      </QueryClientProvider>
    )
  )
  await wait(100)
  while (transcript.hasNextPage) {
    await act(async () => void (await transcript.fetchNextPage()))
    await wait(100)
  }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  status = 'recording'
  revision = 0
  stored = Array.from({ length: 4_999 }, (_, seq) => line(seq))
  fetchMock = setupGlobalFetchMock()
  fetchMock.mockImplementation(async (input) => {
    const afterSeq = new URL(String(input), 'http://localhost').searchParams.get('afterSeq')
    const rest = stored.filter(({ seq }) => afterSeq === null || seq > Number(afterSeq))
    const lines = rest.slice(0, MEETING_TRANSCRIPT_PAGE_SIZE)
    return jsonResponse({
      lines,
      nextAfterSeq: rest.length > lines.length ? lines.at(-1)?.seq : null,
    })
  })
})

afterEach(() => {
  act(() => root.unmount())
  vi.useRealTimers()
})

describe('watching the transcript of a three-hour meeting', () => {
  it('asks for little more than what is new', async () => {
    await open()
    fetchMock.mockClear()
    await wait(5 * MINUTE_MS)
    /** Twelve looks a minute for new lines, and all ten pages once a minute. */
    const perMinute = fetchMock.mock.calls.length / 5
    expect(perMinute).toBeGreaterThan(10)
    expect(perMinute).toBeLessThanOrEqual(23)
  })

  it('shows new lines within seconds, past the end of a page, and speakers within a minute or so', async () => {
    await open()
    stored = [...stored, line(4_999), line(5_000), line(5_001)]
    await wait(6_000)
    expect(shown.map(({ seq }) => seq)).toEqual(stored.map(({ seq }) => seq))

    for (let second = 0; second < 70; second += 5) {
      stored = [
        ...stored.map((stale) => ({ ...stale, speakerLabel: 'Speaker 2' })),
        line(5_002 + second),
      ]
      await wait(5_000)
    }
    await wait(6_000)
    expect(shown).toHaveLength(stored.length)
    expect(shown[0].speakerLabel).toBe('Speaker 2')
  })

  it('goes on after the server was out of reach', async () => {
    stored = [line(0)]
    await open()
    const answer = fetchMock.getMockImplementation()
    fetchMock.mockImplementation(async () => {
      throw new TypeError('Failed to fetch')
    })
    await wait(2 * MINUTE_MS)
    expect(transcript.isError).toBe(true)
    if (answer) fetchMock.mockImplementation(answer)
    stored = [line(0), line(1)]
    await wait(MINUTE_MS)
    expect(shown.map(({ seq }) => seq)).toEqual([0, 1])
  })

  it('shows nothing from the moment a look for new lines is refused', async () => {
    stored = [line(0)]
    await open()
    fetchMock.mockImplementation(async () => jsonResponse({ error: 'Not available' }, 403))
    await wait(10_000)
    expect(shown).toEqual([])
    await wait(MINUTE_MS)
    expect(shown).toEqual([])
  })

  it('shows nothing from the moment the next page is refused', async () => {
    root = createRoot(document.createElement('div'))
    await act(async () =>
      root.render(
        <QueryClientProvider client={new QueryClient()}>
          <Transcript />
        </QueryClientProvider>
      )
    )
    await wait(100)
    expect(shown).not.toHaveLength(0)
    fetchMock.mockImplementation(async () => jsonResponse({ error: 'Not available' }, 403))
    const next = transcript.fetchNextPage()
    await wait(1_000)
    expect(shown).toEqual([])
    expect((await next).error?.message).toBe('Not available')
  })

  it('keeps what it has shown while the server is out of reach', async () => {
    stored = [line(0)]
    await open()
    fetchMock.mockImplementation(async () => jsonResponse({ error: 'Unavailable' }, 503))
    await wait(2 * MINUTE_MS)
    expect(shown).toHaveLength(1)
  })

  it('stops once the meeting is over', async () => {
    status = 'ready'
    await open()
    fetchMock.mockClear()
    await wait(5 * MINUTE_MS)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('shows a transcript transcribed again in place of the old one, nothing of it twice', async () => {
    status = 'processing'
    stored = [line(0), line(1), line(2)]
    await open()
    stored = [line(0), { ...line(3), text: 'refined' }, { ...line(4), text: 'refined' }]
    revision = 1
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <Transcript />
          <Transcript />
        </QueryClientProvider>
      )
    )
    await wait(6_000)
    expect(shown.map(({ seq }) => seq)).toEqual([0, 3, 4])
  })
})
