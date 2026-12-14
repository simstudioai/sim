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
vi.mock('@/hooks/queries/github-stars', () => ({ useGitHubStars: () => ({ data: 0 }) }))
vi.mock('@/ee/sso/components/sso-auth', () => ({ default: () => null }))

import { Tooltip } from '@sim/emcn'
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
  vi.stubGlobal('fetch', fetchMock)
  vi.stubGlobal('matchMedia', () => ({
    matches: false,
    addEventListener: () => {},
    removeEventListener: () => {},
  }))
  Element.prototype.scrollTo = vi.fn()
  Element.prototype.scrollIntoView = vi.fn()
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  act(() =>
    root.render(
      <Tooltip.Provider>
        <ChatClient identifier='support' />
      </Tooltip.Provider>
    )
  )
})

afterEach(() => {
  act(() => root.unmount())
  container.remove()
})

describe('sending a public chat message', () => {
  it.each([
    {
      name: 'the server refuses it',
      respond: () =>
        Promise.resolve(Response.json({ error: 'Owner plan limit reached' }, { status: 402 })),
      says: CHAT_REFUSAL_MESSAGES[402],
    },
    {
      name: 'the connection fails',
      respond: () => Promise.reject(new TypeError('Failed to fetch')),
      says: CHAT_ERROR_MESSAGES.CONNECTION_FAILED,
    },
  ])('explains itself and keeps the message when $name', async ({ respond, says }) => {
    fetchMock.mockImplementation(respond)
    await type('Where is my order?')
    await pressEnter()

    expect(container.querySelector('[role="alert"]')?.textContent).toBe(says)
    expect(container.textContent).not.toContain('Owner plan limit reached')
    expect(input().value).toBe('Where is my order?')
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
