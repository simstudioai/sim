/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/queries/chats', () => ({
  useDeployedChatConfig: () => ({
    data: { kind: 'config', config: { id: 'chat-1', title: 'Chat', description: '' } },
  }),
}))
vi.mock('@/ee/sso/components/sso-auth', () => ({ default: () => null }))

import ChatClient from '@/app/(interfaces)/chat/[identifier]/chat'
import { CHAT_ERROR_MESSAGES, CHAT_REFUSAL_MESSAGES } from '@/app/(interfaces)/chat/constants'

let container: HTMLDivElement
let root: Root
const fetchMock = vi.fn()

const input = () => container.querySelector('textarea') as HTMLTextAreaElement

async function type(text: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')?.set?.call(
      input(),
      text
    )
    input().dispatchEvent(new Event('input', { bubbles: true }))
  })
}

async function pressEnter() {
  await act(async () => {
    input().dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
  })
}

beforeEach(() => {
  ;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
  /** The page scrolls on timers that would otherwise fire after the test's DOM is gone. */
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    }
  )
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<ChatClient identifier='support' />))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('sending a public chat message', () => {
  it.each([
    {
      name: 'the server refuses it',
      respond: () =>
        Promise.resolve(Response.json({ error: 'Owner plan limit reached' }, { status: 402 })),
      notice: CHAT_REFUSAL_MESSAGES[402],
    },
    {
      name: 'the connection fails',
      respond: () => Promise.reject(new TypeError('Failed to fetch')),
      notice: CHAT_ERROR_MESSAGES.CONNECTION_FAILED,
    },
  ])('explains itself and keeps the message when $name', async ({ respond, notice }) => {
    fetchMock.mockImplementation(respond)
    await type('Where is my order?')
    await pressEnter()
    /** The status region speaks a turn's outcome once it settles. */
    await act(async () => {
      vi.runOnlyPendingTimers()
    })

    expect(container.querySelector('[role="status"]')?.textContent).toBe(notice)
    expect(input().value).toBe('Where is my order?')
  })

  it('sends an image attached only a moment earlier', async () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    const picker = container.querySelector('input[type="file"]') as HTMLInputElement
    const image = new File(['pixels'], 'photo.png', { type: 'image/png' })
    Object.defineProperty(picker, 'files', { value: [image], configurable: true })
    await type('What is this?')
    act(() => {
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await pressEnter()

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const { files } = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(files).toMatchObject([{ name: 'photo.png', type: 'image/png' }])
  })

  it('keeps a second message in the input until the first is answered', async () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    await type('First')
    await pressEnter()
    await type('Second')
    await pressEnter()

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(input().value).toBe('Second')
  })
})
