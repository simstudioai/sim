/**
 * @vitest-environment jsdom
 */

import { act } from 'react'
import { stubResizeObserver } from '@sim/testing/mocks/browser-apis.mock'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('@/hooks/queries/chats', () => ({
  useDeployedChatConfig: () => ({
    data: { kind: 'config', config: { id: 'chat-1', title: 'Chat', description: '' } },
  }),
}))

import { DeployedChat } from '@/app/(product)/_components/deployed-chat/deployed-chat'
import {
  CHAT_ERROR_MESSAGES,
  CHAT_REFUSAL_MESSAGES,
} from '@/app/(product)/_lib/data/deployed-chat/constants'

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
  /** A sent message arms its five-minute limit, which would otherwise outlive the test. */
  vi.useFakeTimers()
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  stubResizeObserver()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() => root.render(<DeployedChat identifier='support' renderGate={() => null} />))
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
  vi.clearAllTimers()
  vi.useRealTimers()
})

describe('sending a message to a deployed chat', () => {
  it.each([
    {
      name: 'the server refuses it',
      respond: () =>
        Promise.resolve(Response.json({ error: 'Owner plan limit reached' }, { status: 402 })),
      reason: CHAT_REFUSAL_MESSAGES[402],
    },
    {
      name: 'the connection fails',
      respond: () => Promise.reject(new TypeError('Failed to fetch')),
      reason: CHAT_ERROR_MESSAGES.CONNECTION_FAILED,
    },
  ])('explains itself and keeps the message when $name', async ({ respond, reason }) => {
    fetchMock.mockImplementation(respond)
    await type('Where is my order?')
    await pressEnter()

    expect(container.textContent).toContain(reason)
    expect(input().value).toBe('Where is my order?')
  })

  it('sends a file attached only a moment earlier, typed by its name when the browser cannot', async () => {
    fetchMock.mockReturnValue(new Promise(() => {}))
    const picker = container.querySelector('input[type="file"]') as HTMLInputElement
    const plan = new File(['# Plan'], 'plan.md')
    Object.defineProperty(picker, 'files', { value: [plan], configurable: true })
    await type('What is this?')
    act(() => {
      picker.dispatchEvent(new Event('change', { bubbles: true }))
    })
    await pressEnter()

    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    const { files } = JSON.parse(fetchMock.mock.calls[0][1].body)
    expect(files).toMatchObject([{ name: 'plan.md', type: 'text/markdown' }])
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
