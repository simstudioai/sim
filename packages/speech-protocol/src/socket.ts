import { isRecordLike } from '@sim/utils/object'
import type { SpeechSession, SpeechSessionEvents } from './types'

interface ProviderSocketOptions {
  binary?: boolean
  /** Each message while open; JSON messages arrive parsed, and one that does not parse fails it. */
  onMessage(message: Record<string, unknown> | ArrayBuffer): void
  /** Runs before a failure is reported, to settle what was waiting. */
  beforeFail?(): void
  /** Whether a close the provider makes now was asked for, and so is no failure. */
  closeExpected?(): boolean
  /** Runs on a close that was asked for. */
  onExpectedClose?(): void
}

/**
 * A provider's socket, shared by every adapter: it is closed once, and a close nobody asked for
 * is reported as `onClosed`.
 */
export function openProviderSocket(
  session: SpeechSession,
  events: SpeechSessionEvents,
  options: ProviderSocketOptions
) {
  const socket = new WebSocket(session.url, session.subprotocols)
  if (options.binary) socket.binaryType = 'arraybuffer'
  let closed = false

  function close(): void {
    closed = true
    socket.close()
  }

  function fail(): void {
    if (closed) return
    options.beforeFail?.()
    close()
    events.onClosed()
  }

  socket.onclose = () => {
    if (!options.closeExpected?.()) {
      fail()
      return
    }
    if (closed) return
    closed = true
    options.onExpectedClose?.()
  }
  socket.onmessage = ({ data }) => {
    if (closed) return
    if (data instanceof ArrayBuffer) {
      options.onMessage(data)
      return
    }
    let message: unknown
    try {
      message = JSON.parse(String(data))
    } catch {
      fail()
      return
    }
    if (isRecordLike(message)) options.onMessage(message)
  }

  return {
    socket,
    get closed() {
      return closed
    },
    get open() {
      return socket.readyState === WebSocket.OPEN
    },
    close,
    fail,
  }
}
