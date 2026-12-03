/** @vitest-environment jsdom */

import { act } from 'react'
import { noop } from '@sim/utils/helpers'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { JumpToLatest } from '@/app/workspace/[workspaceId]/home/components/mothership-chat/components/jump-to-latest/jump-to-latest'

const FRAME_MS = 16

let atLatest = false
let root: Root
let container: HTMLDivElement
let scroller: HTMLDivElement
/** Stable across renders, like the chat's refs and its `useCallback` reader. */
const scrollElementRef: { current: HTMLElement | null } = { current: null }
const contentRef: { current: HTMLElement | null } = { current: null }
const isAtLatest = () => atLatest

function render(chatId: string | undefined) {
  act(() =>
    root.render(
      <JumpToLatest
        chatId={chatId}
        scrollElementRef={scrollElementRef}
        contentRef={contentRef}
        enabled
        isAtLatest={isAtLatest}
        onJump={noop}
        onFocusAfterJump={noop}
      />
    )
  )
}

/** The transcript scrolls (a landing step, a user scroll) and the next frame reads it. */
function scrollTo(nowAtLatest: boolean) {
  atLatest = nowAtLatest
  act(() => {
    scroller.dispatchEvent(new Event('scroll'))
    vi.advanceTimersByTime(FRAME_MS * 2)
  })
}

const isShown = () => container.querySelector('button') !== null

describe('JumpToLatest', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame'] })
    vi.stubGlobal(
      'ResizeObserver',
      class {
        observe() {}
        disconnect() {}
      }
    )
    atLatest = false
    scroller = document.createElement('div')
    scrollElementRef.current = scroller
    container = document.createElement('div')
    document.body.append(scroller, container)
    root = createRoot(container)
  })

  afterEach(() => {
    act(() => root.unmount())
    scroller.remove()
    container.remove()
    vi.useRealTimers()
  })

  it('stays hidden while a chat lands, and shows once the user leaves the latest message', () => {
    render('chat-a')
    scrollTo(false)
    expect(isShown()).toBe(false)

    scrollTo(true)
    scrollTo(false)

    expect(isShown()).toBe(true)
  })

  it('shows once the user scrolls a chat whose landing stopped short of the latest message', () => {
    render('chat-a')
    scrollTo(false)
    expect(isShown()).toBe(false)

    // At the very top an upward wheel moves nothing, so no scroll event follows it.
    act(() => {
      scroller.dispatchEvent(new WheelEvent('wheel', { deltaY: -120 }))
      vi.advanceTimersByTime(FRAME_MS * 2)
    })

    expect(isShown()).toBe(true)
  })

  it('hides on a chat switch until the new chat has landed', () => {
    render('chat-a')
    scrollTo(true)
    scrollTo(false)
    expect(isShown()).toBe(true)

    render('chat-b')
    scrollTo(false)
    expect(isShown()).toBe(false)

    scrollTo(true)
    scrollTo(false)
    expect(isShown()).toBe(true)
  })

  it('keeps showing when a pending chat adopts its id', () => {
    render(undefined)
    scrollTo(true)
    scrollTo(false)
    expect(isShown()).toBe(true)

    render('chat-persisted')
    expect(isShown()).toBe(true)

    scrollTo(false)
    expect(isShown()).toBe(true)
  })
})
