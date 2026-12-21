/** @vitest-environment jsdom */

import { act } from 'react'
import type { DesktopMeetingRecording, DesktopMeetingTranscriptEvent } from '@sim/desktop-bridge'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import {
  organizationProviderMock,
  organizationProviderMockFns,
} from '@sim/testing/mocks/organization-provider.mock'
import { noop } from '@sim/utils/helpers'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ApiClientError } from '@/lib/api/client/errors'
import type { LiveTranscript } from '@/app/o/[organizationId]/meetings/[meetingId]/live-transcript'

const { useMeeting, drawn } = vi.hoisted(() => ({ useMeeting: vi.fn(), drawn: { chat: 0 } }))

vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/hooks/queries/meetings', () => ({
  useMeeting,
  isRefused: (error: unknown) => error instanceof ApiClientError && error.status === 403,
}))
vi.mock('@/app/o/[organizationId]/providers/organization-provider', () => organizationProviderMock)
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel', () => ({
  TranscriptPanel: ({ line, onLineChange, heard }: TranscriptProps) => (
    <aside data-line={line} data-heard={heard.lines.size}>
      <button type='button' onClick={() => onLineChange(7)}>
        Line 7
      </button>
    </aside>
  ),
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/meeting-document', () => ({
  MeetingDocument: () => <input aria-label='Notes' />,
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/ask-panel', () => ({
  Ask: ({ onLineSelect }: Pick<TranscriptProps, 'onLineSelect'>) => {
    drawn.chat += 1
    return (
      <button type='button' onClick={() => onLineSelect(9)}>
        Cited line 9
      </button>
    )
  },
}))

import { MeetingWindow } from '@/app/(meeting-window)/o/[organizationId]/meetings/[meetingId]/live/meeting-window'

interface TranscriptProps {
  line: number | null
  onLineChange: (line: number) => void
  onLineSelect: (line: number) => void
  heard: LiveTranscript
}

const MEETING = {
  id: 'meeting-1',
  title: 'Design review',
  status: 'recording',
  transcriptUnavailable: null,
  transcriptRevision: 0,
}
const RECORDING = {
  organizationId: 'org-1',
  meetingId: MEETING.id,
  title: MEETING.title,
  phase: 'recording',
  startedAt: '2026-12-11T10:00:00.000Z',
  elapsedMs: 0,
  capture: 1,
  tracks: { me: 'live', others: 'live' },
  connection: 'online',
  unsentLines: 0,
  notice: null,
  prompt: null,
  resumableUntil: null,
} satisfies DesktopMeetingRecording

let root: Root
let container: HTMLDivElement
let say: (event: DesktopMeetingTranscriptEvent) => void
let record: (recording: DesktopMeetingRecording) => void

const render = () =>
  act(async () => root.render(<MeetingWindow organizationId='org-1' meetingId={MEETING.id} />))

const button = (name: string) =>
  [...container.querySelectorAll('button')].find(({ textContent }) => textContent === name)

const press = (name: string) => act(async () => button(name)?.click())

const transcript = () => container.querySelector('aside')

beforeEach(async () => {
  organizationProviderMockFns.mockUseOrganizationContext.mockReturnValue({
    mothershipAvailable: true,
    searchAccess: { memberScoped: true },
  })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  const meetings = {
    getRecording: async () => RECORDING,
    onRecording: (callback: typeof record) => {
      record = callback
      return noop
    },
    onTranscript: (callback: typeof say) => {
      say = callback
      return noop
    },
    stop: async () => record({ ...RECORDING, phase: 'saving' }),
  }
  vi.stubGlobal('simMeetingWindow', { meetings, isDocked: async () => false })
  useMeeting.mockReturnValue({ data: MEETING, error: null })
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  await render()
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe("a meeting's window", () => {
  it('can still stop the recording once Sim refuses the meeting', async () => {
    useMeeting.mockReturnValue({
      data: MEETING,
      error: new ApiClientError({ status: 403, message: 'Turned off', body: null }),
    })
    await render()
    expect(transcript()).toBeNull()
    await press('Stop')
    expect(button('Stop')).toBeUndefined()
    expect(button('Pause')).toBeUndefined()
  })

  it('keeps the notes being written while the transcript or the chat is over them', async () => {
    const notes = () => container.querySelector('input')
    const input = notes()
    if (input) input.value = 'Ask about the'
    await press('Transcript')
    await press('Ask')
    await press('Ask')
    expect(transcript()).toBeNull()
    expect(notes()?.value).toBe('Ask about the')
  })

  it('goes back to following the transcript after a line was shown and left', async () => {
    await press('Transcript')
    await press('Line 7')
    expect(transcript()?.dataset.line).toBe('7')
    await press('Ask')
    await press('Transcript')
    expect(transcript()).not.toBeNull()
    expect(transcript()?.dataset.line).toBeUndefined()
  })

  it('opens the transcript from the recording controls when Ask is off', async () => {
    organizationProviderMockFns.mockUseOrganizationContext.mockReturnValue({
      mothershipAvailable: false,
      searchAccess: { memberScoped: true },
    })
    await render()
    expect(button('Ask')).toBeUndefined()
    await press('Transcript')
    expect(transcript()).not.toBeNull()
    await press('Transcript')
    expect(transcript()).toBeNull()
  })

  it('shows the line an answer cites', async () => {
    await press('Ask')
    await press('Cited line 9')
    expect(transcript()?.dataset.line).toBe('9')
  })

  it('leaves the chat alone while people talk, and has what they said on returning', async () => {
    await press('Ask')
    const before = drawn.chat
    for (let seq = 0; seq < 20; seq++) {
      await act(async () => {
        const at = { meetingId: MEETING.id, track: 'me' } as const
        say({ ...at, type: 'partial', text: 'wor' })
        say({
          ...at,
          type: 'line',
          seq,
          capture: 1,
          kind: 'speech',
          text: 'word',
          startMs: 0,
          endMs: 0,
        })
        record({ ...RECORDING, unsentLines: seq + 1 })
      })
    }
    expect(drawn.chat).toBe(before)
    await press('Transcript')
    expect(transcript()?.dataset.heard).toBe('20')
  })

  it('lets go of the lines it heard once a second transcription replaces them', async () => {
    await press('Transcript')
    const said = {
      meetingId: MEETING.id,
      type: 'line',
      capture: 1,
      kind: 'speech',
      track: 'me',
      text: 'word',
      startMs: 0,
      endMs: 0,
    } as const
    await act(async () => say({ ...said, seq: 0 }))
    expect(transcript()?.dataset.heard).toBe('1')

    useMeeting.mockReturnValue({ data: { ...MEETING, transcriptRevision: 1 }, error: null })
    await render()
    expect(transcript()?.dataset.heard).toBe('0')
    await act(async () => say({ ...said, capture: 2, seq: 9 }))
    expect(transcript()?.dataset.heard).toBe('1')
  })
})
