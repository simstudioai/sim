/**
 * Framing for the stdio link between the root daemon and its unprivileged file worker.
 *
 * A frame is a 9-byte header (u32 payload length, u8 kind, u32 stream id, all big-endian) and its
 * payload. Each operation is one stream id: the daemon opens it with `call`, data flows as `data`
 * frames closed by `end`, and the worker settles it with `result` or `error`. Data is
 * credit-controlled per stream and direction: a sender starts with {@link INITIAL_CREDIT_BYTES}
 * and may send only what the receiver has granted with `credit` frames as it consumes, so a slow
 * reader on one stream holds back only that stream and buffered bytes stay bounded.
 *
 * The daemon treats everything the worker sends as untrusted: the worker runs as the sandbox user,
 * which session code can also run as, so frames are size-bounded and payloads validated.
 */

export const FRAME_KIND = {
  call: 0,
  result: 1,
  error: 2,
  data: 3,
  end: 4,
  credit: 5,
  cancel: 6,
} as const

export type FrameKind = (typeof FRAME_KIND)[keyof typeof FRAME_KIND]

export interface Frame {
  kind: FrameKind
  id: number
  payload: Uint8Array
}

const HEADER_BYTES = 9

/** Largest payload either side accepts; a listing result is the biggest legitimate frame. */
export const MAX_FRAME_PAYLOAD_BYTES = 16 * 1024 * 1024

/** Bytes a data sender may have outstanding per stream before the receiver grants more. */
export const INITIAL_CREDIT_BYTES = 256 * 1024

/** Largest `data` payload a sender emits. */
const MAX_DATA_FRAME_BYTES = 64 * 1024

const KINDS = new Set<number>(Object.values(FRAME_KIND))

export function encodeFrame(kind: FrameKind, id: number, payload?: Uint8Array): Uint8Array {
  const body = payload ?? new Uint8Array(0)
  const frame = new Uint8Array(HEADER_BYTES + body.byteLength)
  const view = new DataView(frame.buffer)
  view.setUint32(0, body.byteLength)
  view.setUint8(4, kind)
  view.setUint32(5, id)
  frame.set(body, HEADER_BYTES)
  return frame
}

export function encodeJsonFrame(kind: FrameKind, id: number, value: unknown): Uint8Array {
  return encodeFrame(kind, id, new TextEncoder().encode(JSON.stringify(value)))
}

export function encodeCreditFrame(id: number, bytes: number): Uint8Array {
  const payload = new Uint8Array(4)
  new DataView(payload.buffer).setUint32(0, bytes)
  return encodeFrame(FRAME_KIND.credit, id, payload)
}

export function decodeCredit(payload: Uint8Array): number {
  if (payload.byteLength !== 4) throw new Error('Malformed credit frame')
  return new DataView(payload.buffer, payload.byteOffset, 4).getUint32(0)
}

export function decodeJson(payload: Uint8Array): unknown {
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(payload))
}

/** Reassembles frames from arbitrarily split chunks without re-copying the backlog per chunk. */
export class FrameDecoder {
  private chunks: Uint8Array[] = []
  private buffered = 0

  push(chunk: Uint8Array): Frame[] {
    this.chunks.push(chunk)
    this.buffered += chunk.byteLength
    const frames: Frame[] = []
    while (this.buffered >= HEADER_BYTES) {
      const header = this.peek(HEADER_BYTES)
      const view = new DataView(header.buffer, header.byteOffset, HEADER_BYTES)
      const length = view.getUint32(0)
      const kind = view.getUint8(4)
      if (length > MAX_FRAME_PAYLOAD_BYTES) throw new Error('Frame exceeds the payload limit')
      if (!KINDS.has(kind)) throw new Error('Unknown frame kind')
      if (this.buffered < HEADER_BYTES + length) break
      const frame = this.take(HEADER_BYTES + length)
      frames.push({
        kind: kind as FrameKind,
        id: view.getUint32(5),
        payload: frame.subarray(HEADER_BYTES),
      })
    }
    return frames
  }

  private peek(bytes: number): Uint8Array {
    if (this.chunks[0].byteLength >= bytes) return this.chunks[0]
    this.chunks = [this.concat(this.buffered)]
    return this.chunks[0]
  }

  private take(bytes: number): Uint8Array {
    const first = this.chunks[0]
    const taken =
      first.byteLength >= bytes ? first.subarray(0, bytes) : this.concat(bytes).subarray(0, bytes)
    this.consume(bytes)
    return taken
  }

  private concat(bytes: number): Uint8Array {
    const out = new Uint8Array(Math.min(bytes, this.buffered))
    let offset = 0
    for (const chunk of this.chunks) {
      if (offset >= out.byteLength) break
      const part = chunk.subarray(0, out.byteLength - offset)
      out.set(part, offset)
      offset += part.byteLength
    }
    return out
  }

  private consume(bytes: number): void {
    let remaining = bytes
    this.buffered -= bytes
    while (remaining > 0) {
      const first = this.chunks[0]
      if (first.byteLength <= remaining) {
        remaining -= first.byteLength
        this.chunks.shift()
      } else {
        this.chunks[0] = first.subarray(remaining)
        remaining = 0
      }
    }
  }
}

/**
 * Data-sending half of one stream: waits for credit before each chunk, so the sender never has
 * more than the receiver granted outstanding.
 */
export class CreditGate {
  private available = INITIAL_CREDIT_BYTES
  private waiter?: () => void
  private closed = false

  /**
   * Adds credit, capped at the window: an honest receiver only returns what it consumed, so a
   * larger grant comes from a misbehaving peer and must not unbound the sender's buffering.
   */
  grant(bytes: number): void {
    this.available = Math.min(INITIAL_CREDIT_BYTES, this.available + bytes)
    this.waiter?.()
  }

  close(): void {
    this.closed = true
    this.waiter?.()
  }

  get isClosed(): boolean {
    return this.closed
  }

  /** Resolves with how many bytes may be sent now (at most `wanted`), or 0 once closed. */
  async acquire(wanted: number): Promise<number> {
    while (this.available <= 0 && !this.closed) {
      await new Promise<void>((resolve) => {
        this.waiter = resolve
      })
      this.waiter = undefined
    }
    if (this.closed) return 0
    const granted = Math.min(wanted, this.available)
    this.available -= granted
    return granted
  }
}

/**
 * Sends a byte stream as credit-gated `data` frames followed by `end`. Returns false when the
 * gate closed first (the receiver cancelled).
 */
export async function pumpData(
  source: ReadableStream<Uint8Array>,
  gate: CreditGate,
  send: (frame: Uint8Array) => void,
  id: number
): Promise<boolean> {
  const reader = source.getReader()
  try {
    while (true) {
      const { value, done } = await reader.read()
      if (done) break
      for (let offset = 0; offset < value.byteLength; ) {
        const allowed = await gate.acquire(
          Math.min(MAX_DATA_FRAME_BYTES, value.byteLength - offset)
        )
        if (allowed === 0) {
          await reader.cancel()
          return false
        }
        send(encodeFrame(FRAME_KIND.data, id, value.subarray(offset, offset + allowed)))
        offset += allowed
      }
    }
    send(encodeFrame(FRAME_KIND.end, id))
    return true
  } finally {
    reader.releaseLock()
  }
}

/**
 * Receiving half of one stream: a pull-based byte stream fed by `data` frames that grants credit
 * back as its consumer reads, so at most {@link INITIAL_CREDIT_BYTES} wait in memory.
 */
export class InboundStream {
  private readonly queue: Uint8Array[] = []
  private ended = false
  private failure?: Error
  private wake?: () => void
  /** Bytes received but not yet granted back; the sender's credit is the window minus this. */
  private outstanding = 0
  readonly stream: ReadableStream<Uint8Array>

  constructor(grant: (bytes: number) => void, onCancel: () => void) {
    this.stream = new ReadableStream<Uint8Array>({
      pull: async (controller) => {
        while (this.queue.length === 0 && !this.ended && !this.failure) {
          await new Promise<void>((resolve) => {
            this.wake = resolve
          })
          this.wake = undefined
        }
        const chunk = this.queue.shift()
        if (chunk) {
          controller.enqueue(chunk)
          this.outstanding -= chunk.byteLength
          grant(chunk.byteLength)
          return
        }
        if (this.failure) controller.error(this.failure)
        else controller.close()
      },
      cancel: () => {
        this.ended = true
        onCancel()
      },
    })
  }

  /** Accepts a data frame; false when the sender overran the credit it was granted. */
  push(chunk: Uint8Array): boolean {
    this.outstanding += chunk.byteLength
    if (this.outstanding > INITIAL_CREDIT_BYTES) return false
    if (this.ended || chunk.byteLength === 0) return true
    this.queue.push(chunk)
    this.wake?.()
    return true
  }

  end(): void {
    this.ended = true
    this.wake?.()
  }

  fail(error: Error): void {
    this.failure = error
    this.wake?.()
  }
}
