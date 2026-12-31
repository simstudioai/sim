/** @vitest-environment jsdom */

import { act } from 'react'
import type { DesktopMeetingRecording } from '@sim/desktop-bridge'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import {
  organizationProviderMock,
  organizationProviderMockFns,
} from '@sim/testing/mocks/organization-provider.mock'
import { noop } from '@sim/utils/helpers'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResourceAction } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'

const { refetch } = vi.hoisted(() => ({ refetch: vi.fn() }))

vi.mock('next/navigation', () => nextNavigationMock)
vi.mock('@/hooks/queries/meetings', () => ({
  useMeeting: () => ({
    data: {
      id: 'meeting-1',
      title: 'Design review',
      status: 'ready',
      startedAt: '2026-12-11T10:00:00.000Z',
      endedAt: '2026-12-11T10:30:00.000Z',
      owner: { id: 'user-1', name: 'Grace' },
      isOwner: false,
      summary: { gist: '', body: '', edited: false },
      calendarEvent: null,
      attendees: [],
    },
    error: null,
    refetch,
  }),
  useMeetingTranscript: () => ({}),
  useRenameMeeting: () => ({}),
  useDeleteMeeting: () => ({}),
  hasSpeech: () => false,
  isRefused: () => false,
  isRecording: () => false,
}))
vi.mock('@/app/o/[organizationId]/providers/organization-provider', () => organizationProviderMock)
vi.mock('@/app/o/[organizationId]/meetings/use-record-meeting', () => ({
  resumeAction: () => null,
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/meeting-document', () => ({
  MeetingDocument: () => null,
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/meeting-summary', () => ({
  MeetingSummary: () => null,
  useSummarizeAgain: () => ({ start: () => {}, isPending: false, modal: null }),
}))
vi.mock('@/app/o/[organizationId]/meetings/share-meeting-modal', () => ({
  ShareMeetingModal: () => null,
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel', () => ({
  TranscriptPanel: ({ line, onClose }: { line: number | null; onClose: () => void }) => (
    <aside data-line={line}>
      <button type='button' onClick={onClose}>
        Close transcript
      </button>
    </aside>
  ),
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/ask-panel', () => ({
  AskPanel: ({ onLineSelect, onClose }: AskPanelProps) => (
    <section>
      <input aria-label='Draft' />
      <button type='button' onClick={() => onLineSelect(7)}>
        Cited line 7
      </button>
      <button type='button' onClick={onClose}>
        Close Ask
      </button>
    </section>
  ),
}))
vi.mock('@/app/workspace/[workspaceId]/components/resource/resource', () => ({
  Resource: Object.assign(({ children }: { children: React.ReactNode }) => children, {
    Header: ({ actions }: { actions: ResourceAction[] }) =>
      actions.map(({ text, active, onSelect }) => (
        <button key={text} type='button' aria-pressed={active} onClick={onSelect}>
          {text}
        </button>
      )),
  }),
}))

import { MeetingPage } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-page'

interface AskPanelProps {
  onLineSelect: (line: number) => void
  onClose: () => void
}

let root: Root
let container: HTMLDivElement

const button = (name: string) =>
  [...container.querySelectorAll('button')].find(({ textContent }) => textContent === name)

const renderPage = () =>
  act(async () =>
    root.render(
      <NuqsTestingAdapter hasMemory>
        <MeetingPage organizationId='org-1' meetingId='meeting-1' />
      </NuqsTestingAdapter>
    )
  )

const press = (name: string) => act(async () => button(name)?.click())

const isOpen = (name: 'Ask' | 'Transcript') => button(name)?.getAttribute('aria-pressed') === 'true'

const transcript = () => container.querySelector('aside')
const draft = () => container.querySelector('input')

describe('asking about a meeting on its page', () => {
  beforeEach(async () => {
    organizationProviderMockFns.mockUseOrganizationContext.mockReturnValue({
      mothershipAvailable: true,
      searchAccess: { memberScoped: true },
    })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await renderPage()
    await press('Ask')
    const input = draft()
    if (input) input.value = 'What about'
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('opens a cited line beside the chat, and closes it back to the chat', async () => {
    await press('Cited line 7')
    expect(transcript()?.dataset.line).toBe('7')
    expect(isOpen('Ask')).toBe(true)
    await press('Close transcript')
    expect(transcript()).toBeNull()
    expect(isOpen('Ask')).toBe(true)
    expect(draft()?.value).toBe('What about')
  })

  it('keeps a draft while the transcript takes its place, or it is closed', async () => {
    await press('Transcript')
    expect(isOpen('Ask')).toBe(false)
    await press('Ask')
    expect(isOpen('Ask')).toBe(true)
    await press('Close Ask')
    expect(isOpen('Ask')).toBe(false)
    expect(draft()?.value).toBe('What about')
  })
})

describe('a meeting this Mac recorded', () => {
  let record: (recording: DesktopMeetingRecording) => void = noop

  beforeEach(async () => {
    organizationProviderMockFns.mockUseOrganizationContext.mockReturnValue({
      mothershipAvailable: false,
      searchAccess: { memberScoped: false },
    })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal('simMeetingWindow', {
      meetings: {
        getRecording: async () => null,
        onRecording: (callback: typeof record) => {
          record = callback
          return noop
        },
      },
    })
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await renderPage()
    refetch.mockClear()
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('reads the meeting again each time its recording on this Mac moves on', async () => {
    const recording = {
      organizationId: 'org-1',
      meetingId: 'meeting-1',
      title: 'Design review',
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
    await act(async () => record(recording))
    await act(async () => record({ ...recording, phase: 'saving' }))
    await act(async () => record({ ...recording, phase: 'saving', unsentLines: 3 }))
    await act(async () => record({ ...recording, phase: 'stopped' }))
    expect(refetch).toHaveBeenCalledTimes(2)
  })
})
