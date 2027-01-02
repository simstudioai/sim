/** @vitest-environment jsdom */

import { act } from 'react'
import { ToastProvider } from '@sim/emcn'
import { jsonResponse } from '@sim/testing/helpers/http'
import { setupGlobalFetchMock } from '@sim/testing/mocks/fetch.mock'
import { noop } from '@sim/utils/helpers'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Meeting, TranscriptLine } from '@/lib/api/contracts/meetings'
import type { TranscriptRow } from '@/app/o/[organizationId]/meetings/[meetingId]/transcript'

/** The real list draws only the rows in view, and there is no view here. */
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/transcript-list', () => ({
  TIMESTAMP_COLUMN: 'w-14 shrink-0',
  TranscriptList: ({ rows }: { rows: TranscriptRow[] }) => (
    <ol>
      {rows.map((row) => (
        <li key={row.key}>{row.kind === 'speech' && row.line.seq}</li>
      ))}
    </ol>
  ),
}))

import {
  type LiveTranscript,
  NOTHING_HEARD,
} from '@/app/o/[organizationId]/meetings/[meetingId]/live-transcript'
import { TranscriptPanel } from '@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel'

const MEETING: Meeting = {
  id: '8f14e45f-ceea-467f-9b1c-2d6f3f1f0a11',
  title: 'Design review',
  status: 'recording',
  startedAt: '2026-12-11T10:00:00.000Z',
  endedAt: null,
  timeZone: 'UTC',
  owner: { id: 'user-1', name: 'Grace' },
  isOwner: true,
  summary: null,
  summaryFailure: null,
  importSource: null,
  notes: null,
  calendarEvent: null,
  attendees: [],
  speakers: [],
  transcriptUnavailable: null,
  outOfUsage: false,
  transcriptFullAtMs: null,
  transcriptRevision: 0,
  callNotice: null,
  recorder: null,
}

const line = (seq: number): TranscriptLine => ({
  seq,
  capture: 1,
  kind: 'speech',
  track: 'me',
  speakerLabel: null,
  speakerName: null,
  text: 'words',
  startMs: seq,
  endMs: seq,
})

/** The last line said, which Sim has yet to store. */
const HEARD: LiveTranscript = { ...NOTHING_HEARD, lines: new Map([[2, line(2)]]) }

type Answer = () => Response | Promise<Response>

const answers = (lines: TranscriptLine[], nextAfterSeq: number | null = null): Answer => {
  return () => jsonResponse({ lines, nextAfterSeq })
}
const fails: Answer = () => jsonResponse({ error: 'Out of reach' }, 503)
const never: Answer = () => new Promise(noop)

/** What Sim says to a first read of the transcript, and to a read of what follows line 0. */
let first: Answer
let next: Answer
let client: QueryClient
let root: Root
let container: HTMLDivElement

const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms))

async function open(heard: LiveTranscript) {
  act(() =>
    root.render(
      <QueryClientProvider client={client}>
        <ToastProvider>
          <TranscriptPanel
            organizationId='org-1'
            meeting={MEETING}
            line={null}
            onLineChange={noop}
            heard={heard}
          />
        </ToastProvider>
      </QueryClientProvider>
    )
  )
  await wait(3_000)
}

const search = () => container.querySelector('input')
const shown = () => [...container.querySelectorAll('li')].map(({ textContent }) => textContent)
const retry = () =>
  [...container.querySelectorAll('button')].find(({ textContent }) => textContent === 'Try again')

async function pressRetry() {
  act(() => retry()?.click())
  await wait(3_000)
}

describe('the transcript of a meeting being recorded', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
    )
    first = answers([line(0)], 0)
    next = answers([line(1)])
    setupGlobalFetchMock().mockImplementation(async (input) =>
      String(input).includes('afterSeq') ? next() : first()
    )
    client = new QueryClient()
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
    vi.useRealTimers()
  })

  it('waits for all of it, then keeps a search going as another page begins', async () => {
    let answer: (response: Response) => void = noop
    next = () =>
      new Promise((resolve) => {
        answer = resolve
      })
    await open(NOTHING_HEARD)
    expect(search()).toBeNull()
    next = never
    answer(jsonResponse({ lines: [line(1)], nextAfterSeq: null }))
    await wait(100)
    const input = search()
    input?.focus()
    act(() =>
      client.setQueriesData({ queryKey: [] }, (data: unknown) =>
        data && typeof data === 'object' && 'pages' in data
          ? { pages: [{ lines: [line(0)], nextAfterSeq: 0 }], pageParams: [undefined] }
          : data
      )
    )
    await wait(100)
    expect(input).not.toBeNull()
    expect(shown()).toEqual(['0'])
    expect(document.activeElement).toBe(input)
  })

  it('tells what is being said from all there is, until it can read what came before', async () => {
    first = fails
    await open(HEARD)
    expect(shown()).toEqual(['2'])
    expect(retry()).toBeDefined()
    first = answers([line(0), line(1)])
    await pressRetry()
    expect(shown()).toEqual(['0', '1', '2'])
    expect(retry()).toBeUndefined()
  })

  it('says a page is missing from the middle, and reads on from it', async () => {
    next = fails
    await open(HEARD)
    expect(shown()).toEqual(['0', '2'])
    next = answers([line(1)])
    await pressRetry()
    expect(shown()).toEqual(['0', '1', '2'])
    expect(retry()).toBeUndefined()
  })

  it('copies all of it, reading first what it could not before', async () => {
    let copied = ''
    vi.stubGlobal('navigator', {
      clipboard: {
        writeText: async (text: string) => {
          copied = text
        },
      },
    })
    first = fails
    await open(HEARD)
    first = answers([line(0), line(1)])
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Copy transcript"]')?.click())
    await wait(3_000)
    expect(copied.match(/words/g)).toHaveLength(3)
  })

  it('keeps the lines heard in sight while it tries again', async () => {
    first = fails
    await open(HEARD)
    first = never
    await pressRetry()
    expect(shown()).toEqual(['2'])
  })

  it('has nothing to try again when only a check for changes fails', async () => {
    await open(HEARD)
    first = fails
    next = fails
    await wait(5 * 60_000)
    expect(shown()).toEqual(['0', '1', '2'])
    expect(retry()).toBeUndefined()
  })
})
