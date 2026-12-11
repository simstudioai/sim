/** @vitest-environment jsdom */

import { act } from 'react'
import { noop } from '@sim/utils/helpers'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Meeting } from '@/lib/api/contracts/meetings'

const { useMeetingTranscript } = vi.hoisted(() => ({ useMeetingTranscript: vi.fn() }))

vi.mock('@/hooks/queries/meetings', () => ({ useMeetingTranscript, isInProgress: () => true }))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/transcript-list', () => ({
  TranscriptList: () => null,
}))

import { NOTHING_HEARD } from '@/app/o/[organizationId]/meetings/[meetingId]/live-transcript'
import { TranscriptPanel } from '@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel'

const MEETING: Meeting = {
  id: 'meeting-1',
  title: 'Design review',
  status: 'recording',
  startedAt: '2026-12-11T10:00:00.000Z',
  endedAt: null,
  timeZone: 'UTC',
  owner: { id: 'user-1', name: 'Grace' },
  isOwner: true,
  summary: null,
  transcriptUnavailable: null,
  transcriptFullAtMs: null,
  recorder: null,
}
const LINE = {
  seq: 0,
  capture: 1,
  kind: 'speech',
  track: 'me',
  speakerLabel: null,
  text: 'words',
  startMs: 0,
  endMs: 0,
}

let root: Root
let container: HTMLDivElement

function show(transcript: { hasNextPage: boolean; isFetchNextPageError?: boolean }) {
  useMeetingTranscript.mockReturnValue({
    data: { pages: [{ lines: [LINE], nextAfterSeq: null }] },
    isPending: false,
    isFetching: true,
    error: null,
    ...transcript,
  })
  act(() =>
    root.render(
      <TranscriptPanel
        organizationId='org-1'
        meeting={MEETING}
        line={null}
        onLineChange={noop}
        heard={NOTHING_HEARD}
      />
    )
  )
}

const search = () => container.querySelector('input')

describe('the transcript of a meeting being recorded', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'IntersectionObserver',
      class {
        observe() {}
        disconnect() {}
      }
    )
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('waits for all of it, then keeps a search going as another page begins', () => {
    show({ hasNextPage: true })
    expect(search()).toBeNull()
    show({ hasNextPage: false })
    const input = search()
    input?.focus()
    show({ hasNextPage: true })
    expect(input).not.toBeNull()
    expect(document.activeElement).toBe(input)
  })

  it('shows what it has when the rest cannot be read', () => {
    show({ hasNextPage: true, isFetchNextPageError: true })
    expect(search()).not.toBeNull()
  })
})
