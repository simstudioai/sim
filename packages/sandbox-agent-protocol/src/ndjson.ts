import { SANDBOX_AGENT_MAX_NDJSON_LINE_BYTES } from './constants'
import { type ProcessEvent, processEventSchema } from './schemas'

/** One NDJSON line: compact JSON plus a newline. JSON escapes every newline inside a string. */
export function encodeNdjson(value: unknown): string {
  return `${JSON.stringify(value)}\n`
}

const NEWLINE = 0x0a

/** A line exceeded the decoder's bound, was not UTF-8 or JSON, or the stream ended mid-line. */
export class NdjsonDecodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NdjsonDecodeError'
  }
}

/**
 * Incremental NDJSON decoder over a byte stream. Chunks may split lines and multi-byte
 * characters anywhere. Lines are split on the newline byte, which never occurs inside a UTF-8
 * multi-byte sequence, so the bound is measured in bytes: a line longer than `maxLineBytes`
 * throws instead of buffering without bound, and {@link finish} throws when the stream ended
 * mid-line, since a truncated final event is a transport failure rather than an event.
 */
export class NdjsonDecoder {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true })
  private pending: Uint8Array[] = []
  private pendingBytes = 0

  constructor(private readonly maxLineBytes = SANDBOX_AGENT_MAX_NDJSON_LINE_BYTES) {}

  /** Returns every value completed by this chunk, in order. */
  push(chunk: Uint8Array): unknown[] {
    const values: unknown[] = []
    let start = 0
    for (let newline = chunk.indexOf(NEWLINE); newline !== -1; ) {
      const line = this.takeLine(chunk.subarray(start, newline))
      if (line.trim()) values.push(this.parse(line))
      start = newline + 1
      newline = chunk.indexOf(NEWLINE, start)
    }
    const rest = chunk.subarray(start)
    if (rest.byteLength > 0) {
      this.charge(rest.byteLength)
      this.pending.push(rest.slice())
    }
    return values
  }

  /** Asserts the stream ended on a line boundary. */
  finish(): void {
    const rest = this.takeLine(new Uint8Array(0))
    if (rest.trim()) throw new NdjsonDecodeError('NDJSON stream ended mid-line')
  }

  private charge(bytes: number): void {
    this.pendingBytes += bytes
    if (this.pendingBytes > this.maxLineBytes) {
      throw new NdjsonDecodeError(`NDJSON line exceeds ${this.maxLineBytes} bytes`)
    }
  }

  /** Joins the buffered start of a line with its final piece and decodes it. */
  private takeLine(tail: Uint8Array): string {
    this.charge(tail.byteLength)
    const line = new Uint8Array(this.pendingBytes)
    let offset = 0
    for (const part of [...this.pending, tail]) {
      line.set(part, offset)
      offset += part.byteLength
    }
    this.pending = []
    this.pendingBytes = 0
    try {
      return this.decoder.decode(line)
    } catch {
      throw new NdjsonDecodeError('NDJSON line is not valid UTF-8')
    }
  }

  private parse(line: string): unknown {
    try {
      return JSON.parse(line)
    } catch {
      throw new NdjsonDecodeError('NDJSON line is not valid JSON')
    }
  }
}

/**
 * Decodes and validates a process event stream (`POST /v1/processes`, `GET .../events`) one event
 * at a time. A malformed line throws {@link NdjsonDecodeError}, an event outside the protocol a
 * `ZodError`, and a stream that ends mid-line throws once it is exhausted. Breaking out of the
 * loop early returns the source iterator, which cancels a response body.
 */
export async function* readProcessEvents(
  body: AsyncIterable<Uint8Array>
): AsyncGenerator<ProcessEvent, void, undefined> {
  const decoder = new NdjsonDecoder()
  for await (const chunk of body) {
    for (const value of decoder.push(chunk)) yield processEventSchema.parse(value)
  }
  decoder.finish()
}
