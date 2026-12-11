/** @vitest-environment jsdom */

import { act } from 'react'
import { noop } from '@sim/utils/helpers'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Meeting } from '@/lib/api/contracts/meetings'

const { useMeetingTranscript, fetchNextPage } = vi.hoisted(() => ({
  useMeetingTranscript: vi.fn(),
  fetchNextPage: vi.fn(),
}))

vi.mock('@/hooks/queries/meetings', () => ({ useMeetingTranscript, isInProgress: () => true }))

import { TranscriptPanel } from '@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel'

const MEETING: Meeting = {
  id: 'meeting-1',
  title: 'Design review',
  status: 'ready',
  startedAt: '2026-12-11T10:00:00.000Z',
  endedAt: '2026-12-11T10:30:00.000Z',
  timeZone: 'UTC',
  owner: { id: 'user-1', name: 'Grace' },
  isOwner: true,
  summary: null,
  transcriptUnavailable: null,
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

const show = () =>
  act(() =>
    root.render(
      <TranscriptPanel
        organizationId='org-1'
        meeting={MEETING}
        line={null}
        onLineChange={noop}
        onClose={noop}
      />
    )
  )

function search(text: string) {
  const input = container.querySelector('input')
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.call(input, text)
  act(() => void input?.dispatchEvent(new Event('input', { bubbles: true })))
}

describe('searching a transcript', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    for (const observer of ['IntersectionObserver', 'ResizeObserver'])
      vi.stubGlobal(
        observer,
        class {
          observe() {}
          unobserve() {}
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

  it('offers to go on when the rest of it could not be read, rather than finding nothing', () => {
    useMeetingTranscript.mockReturnValue({
      data: { pages: [{ lines: [LINE], nextAfterSeq: 0 }] },
      isPending: false,
      isFetching: false,
      hasNextPage: true,
      isFetchNextPageError: true,
      error: new Error('Out of reach'),
      fetchNextPage,
    })
    show()
    search('absent')
    expect(container.textContent).not.toContain('No results')
    act(() =>
      [...container.querySelectorAll('button')]
        .find(({ textContent }) => textContent === 'Retry')
        ?.click()
    )
    expect(fetchNextPage).toHaveBeenCalledOnce()
  })
})
