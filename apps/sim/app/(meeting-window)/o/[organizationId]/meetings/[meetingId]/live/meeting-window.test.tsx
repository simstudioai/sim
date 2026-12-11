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

const { useMeeting, transcript, ask } = vi.hoisted(() => ({
  useMeeting: vi.fn(),
  transcript: vi.fn(),
  ask: vi.fn(),
}))

vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/hooks/queries/meetings', () => ({
  useMeeting,
  isRefused: (error: unknown) => error instanceof ApiClientError && error.status === 403,
}))
vi.mock('@/app/o/[organizationId]/providers/organization-provider', () => organizationProviderMock)
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel', () => ({
  TranscriptPanel: transcript,
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/ask-panel', () => ({ Ask: ask }))

import { MeetingWindow } from '@/app/(meeting-window)/o/[organizationId]/meetings/[meetingId]/live/meeting-window'

const MEETING = { id: 'meeting-1', title: 'Design review', status: 'recording' }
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
let stop: ReturnType<typeof vi.fn>
let say: (event: DesktopMeetingTranscriptEvent) => void
let record: (recording: DesktopMeetingRecording) => void

const render = () =>
  act(async () => root.render(<MeetingWindow organizationId='org-1' meetingId={MEETING.id} />))

const button = (name: string) =>
  [...container.querySelectorAll('button')].find(({ textContent }) => textContent === name)

const press = (name: string) => act(async () => button(name)?.click())

const panel = () => transcript.mock.lastCall?.[0]

beforeEach(async () => {
  organizationProviderMockFns.mockUseOrganizationContext.mockReturnValue({
    mothershipAvailable: true,
    searchAccess: { memberScoped: true },
  })
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  transcript.mockReturnValue(null)
  ask.mockReturnValue(null)
  stop = vi.fn()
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
    stop,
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
    transcript.mockClear()
    await render()
    expect(transcript).not.toHaveBeenCalled()
    await press('Stop')
    expect(stop).toHaveBeenCalledOnce()
  })

  it('goes back to following the transcript after a line was shown and left', async () => {
    await act(async () => panel().onLineChange(7))
    expect(panel().line).toBe(7)
    await press('Ask')
    await press('Transcript')
    expect(panel().line).toBeNull()
  })

  it('shows the line an answer cites', async () => {
    await press('Ask')
    await act(async () => ask.mock.lastCall?.[0].onLineSelect(9))
    expect(panel().line).toBe(9)
  })

  it('leaves the chat alone while people talk, and has what they said on returning', async () => {
    await press('Ask')
    ask.mockClear()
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
    expect(ask).not.toHaveBeenCalled()
    await press('Transcript')
    expect(panel().heard.lines.size).toBe(20)
  })
})
