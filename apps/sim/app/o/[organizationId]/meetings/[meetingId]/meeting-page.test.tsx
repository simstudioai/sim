/** @vitest-environment jsdom */

import { act, useState } from 'react'
import { nextNavigationMock } from '@sim/testing/mocks/next-navigation.mock'
import {
  organizationProviderMock,
  organizationProviderMockFns,
} from '@sim/testing/mocks/organization-provider.mock'
import { NuqsTestingAdapter } from 'nuqs/adapters/testing'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ResourceAction } from '@/app/workspace/[workspaceId]/components/resource/components/resource-header'

const { ask, transcript } = vi.hoisted(() => ({ ask: vi.fn(), transcript: vi.fn() }))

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
      summary: { gist: '', body: '' },
    },
    error: null,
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
  useResumeMeeting: () => null,
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/meeting-summary', () => ({
  MeetingSummary: () => null,
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/share-meeting-modal', () => ({
  ShareMeetingModal: () => null,
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/transcript-panel', () => ({
  TranscriptPanel: transcript,
}))
vi.mock('@/app/o/[organizationId]/meetings/[meetingId]/ask-panel', () => ({ AskPanel: ask }))
vi.mock('@/app/workspace/[workspaceId]/components/resource/resource', () => ({
  Resource: Object.assign(({ children }: { children: React.ReactNode }) => children, {
    Header: ({ actions }: { actions: ResourceAction[] }) =>
      actions.map(({ text, onSelect }) => (
        <button key={text} type='button' onClick={onSelect}>
          {text}
        </button>
      )),
  }),
}))

import { MeetingPage } from '@/app/o/[organizationId]/meetings/[meetingId]/meeting-page'

let root: Root
let container: HTMLDivElement
/** Grows each time the chat is made anew, and with it any draft or running answer lost. */
let chats: number

const press = (name: string) =>
  act(async () =>
    [...container.querySelectorAll('button')].find((button) => button.textContent === name)?.click()
  )

const chat = () => ask.mock.lastCall?.[0]
const isChatShown = () => container.querySelector('section')?.classList.contains('hidden') === false

describe('asking about a meeting on its page', () => {
  beforeEach(async () => {
    organizationProviderMockFns.mockUseOrganizationContext.mockReturnValue({
      mothershipAvailable: true,
      searchAccess: { memberScoped: true },
    })
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    chats = 0
    ask.mockImplementation(function Chat({ className }: { className?: string }) {
      useState(() => {
        chats += 1
      })
      return <section className={className} />
    })
    transcript.mockReturnValue(null)
    container = document.createElement('div')
    document.body.append(container)
    root = createRoot(container)
    await act(async () =>
      root.render(
        <NuqsTestingAdapter hasMemory>
          <MeetingPage organizationId='org-1' meetingId='meeting-1' />
        </NuqsTestingAdapter>
      )
    )
    await press('Ask')
  })

  afterEach(() => {
    act(() => root.unmount())
    container.remove()
  })

  it('opens a cited line beside the chat, and closes it back to the chat', async () => {
    await act(async () => chat().onLineSelect(7))
    expect(transcript.mock.lastCall?.[0].line).toBe(7)
    expect(isChatShown()).toBe(true)
    const close = transcript.mock.lastCall?.[0].onClose
    transcript.mockClear()
    await act(async () => close())
    expect(transcript).not.toHaveBeenCalled()
    expect(isChatShown()).toBe(true)
    expect(chats).toBe(1)
  })

  it('keeps the chat while the transcript takes its place, or it is closed', async () => {
    await press('Transcript')
    expect(isChatShown()).toBe(false)
    await press('Ask')
    expect(isChatShown()).toBe(true)
    await act(async () => chat().onClose())
    expect(isChatShown()).toBe(false)
    expect(chats).toBe(1)
  })
})
