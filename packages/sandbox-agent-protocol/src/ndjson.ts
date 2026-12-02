import { SANDBOX_AGENT_MAX_NDJSON_LINE_BYTES } from './constants'
import { type ProcessEvent, processEventSchema } from './schemas'

/** One NDJSON line: compact JSON plus a newline. JSON escapes every newline inside a string. */
export function encodeNdjson(value: unknown): string {
  return `${JSON.stringify(value)}\n`
}

/** A line exceeded the decoder's bound, or the stream ended mid-line. */
export class NdjsonDecodeError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'NdjsonDecodeError'
  }
}

/**
 * Incremental NDJSON decoder over a byte stream. Chunks may split lines and multi-byte
 * characters anywhere. A line longer than `maxLineBytes` throws instead of buffering without
 * bound, and {@link finish} throws when the stream ended mid-line, since a truncated final event
 * is a transport failure rather than an event.
 */
export class NdjsonDecoder {
  private readonly decoder = new TextDecoder('utf-8', { fatal: true })
  private pending = ''

  constructor(private readonly maxLineBytes = SANDBOX_AGENT_MAX_NDJSON_LINE_BYTES) {}

  /** Returns every value completed by this chunk, in order. */
  push(chunk: Uint8Array): unknown[] {
    this.pending += this.decoder.decode(chunk, { stream: true })
    const values: unknown[] = []
    let newline = this.pending.indexOf('\n')
    while (newline !== -1) {
      const line = this.pending.slice(0, newline)
      this.pending = this.pending.slice(newline + 1)
      if (line.trim()) values.push(this.parse(line))
      newline = this.pending.indexOf('\n')
    }
    if (this.pending.length > this.maxLineBytes) {
      throw new NdjsonDecodeError(`NDJSON line exceeds ${this.maxLineBytes} bytes`)
    }
    return values
  }

  /** Asserts the stream ended on a line boundary. */
  finish(): void {
    this.pending += this.decoder.decode()
    if (this.pending.trim()) throw new NdjsonDecodeError('NDJSON stream ended mid-line')
    this.pending = ''
  }

  private parse(line: string): unknown {
    if (line.length > this.maxLineBytes) {
      throw new NdjsonDecodeError(`NDJSON line exceeds ${this.maxLineBytes} bytes`)
    }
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
