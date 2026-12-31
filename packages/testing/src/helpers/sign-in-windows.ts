import { vi } from 'vitest'

interface SignInWindow {
  /** Set it for what the page reads once the window is closed, or is isolated from the page. */
  closed: boolean
  opener: unknown
  location: { replace: (url: string) => void }
  close: () => void
}

/**
 * Stubs `window.open` and `BroadcastChannel` for a page that sends a window it opened to sign in
 * somewhere, and hears how that went over a channel. Unlike a real channel, `post` delivers at once,
 * so it works under fake timers, and `openChannels` shows any the page left open.
 *
 * @example
 * ```ts
 * const signIn = stubSignInWindows()
 * act(() => connect())
 * signIn.windows[0].closed = true
 * act(() => signIn.post(channelName, 'connected'))
 * ```
 */
export function stubSignInWindows() {
  const windows: SignInWindow[] = []
  const openChannels = new Set<FakeBroadcastChannel>()

  class FakeBroadcastChannel {
    onmessage: ((event: { data: unknown }) => void) | null = null
    constructor(readonly name: string) {
      openChannels.add(this)
    }
    close() {
      openChannels.delete(this)
    }
  }

  vi.stubGlobal('BroadcastChannel', FakeBroadcastChannel)
  vi.stubGlobal('open', () => {
    const opened: SignInWindow = {
      closed: false,
      opener: null,
      location: { replace: () => {} },
      close: () => {
        opened.closed = true
      },
    }
    windows.push(opened)
    return opened
  })

  return {
    windows,
    openChannels,
    /** Delivers a message that another window posts to the channel. */
    post: (name: string, data: unknown) => {
      for (const channel of [...openChannels]) {
        if (channel.name === name) channel.onmessage?.({ data })
      }
    },
  }
}
