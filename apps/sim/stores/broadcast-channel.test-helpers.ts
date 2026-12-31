import { vi } from 'vitest'

type Listener = (event: MessageEvent) => void

/**
 * An in-memory BroadcastChannel with the browser's delivery rule: a message reaches every other
 * open channel of the same name, never the one that sent it. Node's own BroadcastChannel also
 * reaches the test files running beside this one, so a test using it hears their messages.
 */
export class InMemoryBroadcastChannel {
  private static open = new Set<InMemoryBroadcastChannel>()
  private readonly listeners = new Set<Listener>()
  onmessage: Listener | null = null

  constructor(readonly name: string) {
    InMemoryBroadcastChannel.open.add(this)
  }

  postMessage(data: unknown): void {
    for (const channel of InMemoryBroadcastChannel.open) {
      if (channel === this || channel.name !== this.name) continue
      setTimeout(() => channel.deliver(new MessageEvent('message', { data })), 0)
    }
  }

  addEventListener(_type: 'message', listener: Listener): void {
    this.listeners.add(listener)
  }

  removeEventListener(_type: 'message', listener: Listener): void {
    this.listeners.delete(listener)
  }

  close(): void {
    InMemoryBroadcastChannel.open.delete(this)
  }

  private deliver(event: MessageEvent): void {
    if (!InMemoryBroadcastChannel.open.has(this)) return
    this.onmessage?.(event)
    for (const listener of this.listeners) listener(event)
  }
}

/**
 * Makes the global BroadcastChannel in-memory until the current test ends; a channel the module under
 * test creates meanwhile stays in-memory for the rest of the file.
 */
export function useInMemoryBroadcastChannel(): void {
  vi.stubGlobal('BroadcastChannel', InMemoryBroadcastChannel)
}
