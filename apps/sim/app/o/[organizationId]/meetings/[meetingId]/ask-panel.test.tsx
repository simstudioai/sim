/** @vitest-environment jsdom */

import { act, type ReactNode } from 'react'
import { ToastProvider } from '@sim/emcn'
import { authClientMock } from '@sim/testing/mocks/auth-client.mock'
import { noop } from '@sim/utils/helpers'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Meeting } from '@/lib/api/contracts/meetings'

const { useChat } = vi.hoisted(() => ({ useChat: vi.fn() }))

vi.mock('@/lib/auth/client', () => authClientMock)
vi.mock('@/hooks/queries/meeting-chat', () => ({ useMeetingChat: () => ({ data: 'chat-1' }) }))
vi.mock('@/app/workspace/[workspaceId]/home/hooks/use-chat', () => ({
  useChat,
  getMothershipUseChatOptions: () => ({}),
}))
vi.mock('@/app/workspace/[workspaceId]/home/components/mothership-chat/mothership-chat', () => ({
  MothershipChat: ({ composer }: { composer: ReactNode }) => composer,
}))
vi.mock(
  '@/app/workspace/[workspaceId]/home/components/message-content/components/special-tags/search-integration-connection',
  () => ({ SearchIntegrationConnection: () => null })
)

import { Ask } from '@/app/o/[organizationId]/meetings/[meetingId]/ask-panel'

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
const QUESTION = 'Who owns the launch?'
const ASKED = { id: 'm1', role: 'user', content: QUESTION }
const IDLE = {
  messages: [],
  messageQueue: [],
  isSending: false,
  error: null,
  sendMessage: noop,
}

let root: Root
let container: HTMLDivElement

/** Shows the panel as the chat now stands. */
function show(chat: object, meeting = MEETING) {
  useChat.mockReturnValue({ ...IDLE, ...chat })
  act(() =>
    root.render(
      <ToastProvider>
        <Ask organizationId='org-1' meeting={meeting} onLineSelect={noop} />
      </ToastProvider>
    )
  )
}

const composer = () => container.querySelector('textarea')

function type(text: string) {
  const input = composer()
  Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(input, text)
  act(() => void input?.dispatchEvent(new Event('input', { bubbles: true })))
}

/** Asks the question, as far as the chat showing it while it is sent. */
async function ask() {
  show(IDLE)
  type(QUESTION)
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[aria-label="Ask"]')?.click()
  )
  show({ isSending: true, messages: [ASKED] })
  expect(composer()?.value).toBe('')
}

describe('asking a question that fails', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    vi.stubGlobal(
      'ResizeObserver',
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

  it('gives it back once it is gone from the chat', async () => {
    await ask()
    show({ error: { title: 'Too many requests' }, messages: [ASKED] })
    expect(composer()?.value).toBe('')
    show({ error: { title: 'Too many requests' } })
    expect(composer()?.value).toBe(QUESTION)
  })

  it('does not write over what they have begun to ask instead', async () => {
    await ask()
    type('Something else')
    show({ error: { title: 'Too many requests' } })
    expect(composer()?.value).toBe('Something else')
  })

  it('leaves it to the queue when it will be sent again', async () => {
    await ask()
    show({ error: { title: 'Retrying.' }, messageQueue: [{ id: 'q1', content: QUESTION }] })
    expect(composer()?.value).toBe('')
  })

  it('keeps a draft when catching up instead', async () => {
    show(IDLE, { ...MEETING, status: 'recording', endedAt: null })
    type('Half a question')
    await act(async () =>
      [...container.querySelectorAll('button')]
        .find(({ textContent }) => textContent === 'Catch me up')
        ?.click()
    )
    expect(composer()?.value).toBe('Half a question')
  })

  it('leaves it in the chat when only the answer was cut short', async () => {
    await ask()
    show({ error: { title: 'Failed to reconnect' }, messages: [ASKED] })
    expect(composer()?.value).toBe('')
  })
})
