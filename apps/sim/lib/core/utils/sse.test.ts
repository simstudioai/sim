import { describe, expect, it, vi } from 'vitest'
import { readSSEEvents, readSSELines } from '@/lib/core/utils/sse'

function createStreamFromChunks(chunks: Uint8Array[]): ReadableStream<Uint8Array> {
  let index = 0
  return new ReadableStream({
    pull(controller) {
      if (index < chunks.length) {
        controller.enqueue(chunks[index])
        index++
      } else {
        controller.close()
      }
    },
  })
}

function streamFromStringChunks(chunks: string[]): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return createStreamFromChunks(chunks.map((c) => encoder.encode(c)))
}

describe('readSSEEvents', () => {
  it('parses `\\n\\n`-framed events', async () => {
    const stream = streamFromStringChunks([
      'data: {"n":1}\n\n',
      'data: {"n":2}\n\n',
      'data: {"n":3}\n\n',
    ])
    const events: number[] = []
    await readSSEEvents<{ n: number }>(stream, {
      onEvent: (e) => {
        events.push(e.n)
      },
    })
    expect(events).toEqual([1, 2, 3])
  })

  it('parses `\\n`-framed events', async () => {
    const stream = streamFromStringChunks(['data: {"n":1}\ndata: {"n":2}\ndata: {"n":3}\n'])
    const events: number[] = []
    await readSSEEvents<{ n: number }>(stream, {
      onEvent: (e) => {
        events.push(e.n)
      },
    })
    expect(events).toEqual([1, 2, 3])
  })

  it('reassembles events split across chunk boundaries', async () => {
    const stream = streamFromStringChunks(['data: {"ms', 'g":"hel', 'lo"}\n\n'])
    const events: Array<{ msg: string }> = []
    await readSSEEvents<{ msg: string }>(stream, {
      onEvent: (e) => {
        events.push(e)
      },
    })
    expect(events).toEqual([{ msg: 'hello' }])
  })

  it('emits a final data: line that has no trailing newline (stream tail)', async () => {
    const stream = streamFromStringChunks(['data: {"n":1}\n', 'data: {"n":2}'])
    const events: number[] = []
    await readSSEEvents<{ n: number }>(stream, {
      onEvent: (e) => {
        events.push(e.n)
      },
    })
    expect(events).toEqual([1, 2])
  })

  it('flushes a multi-byte character in the final unterminated line', async () => {
    const encoder = new TextEncoder()
    const euro = encoder.encode('€')
    const chunk1 = new Uint8Array([...encoder.encode('data: {"s":"'), euro[0], euro[1]])
    const chunk2 = new Uint8Array([euro[2], ...encoder.encode('"}')])
    const stream = createStreamFromChunks([chunk1, chunk2])
    const events: Array<{ s: string }> = []
    await readSSEEvents<{ s: string }>(stream, {
      onEvent: (e) => {
        events.push(e)
      },
    })
    expect(events).toEqual([{ s: '€' }])
  })

  it('routes unparseable payloads to onParseError and continues', async () => {
    const stream = streamFromStringChunks(['data: not-json\n\n', 'data: {"n":2}\n\n'])
    const events: number[] = []
    const onParseError = vi.fn()
    await readSSEEvents<{ n: number }>(stream, {
      onEvent: (e) => {
        events.push(e.n)
      },
      onParseError,
    })
    expect(events).toEqual([2])
    expect(onParseError).toHaveBeenCalledTimes(1)
    expect(onParseError).toHaveBeenCalledWith('not-json', expect.any(Error))
  })

  it('surfaces a fatal parse error when onParseError throws', async () => {
    const stream = streamFromStringChunks(['data: not-json\n\n', 'data: {"n":2}\n\n'])
    const events: number[] = []
    await expect(
      readSSEEvents<{ n: number }>(stream, {
        onEvent: (e) => {
          events.push(e.n)
        },
        onParseError: () => {
          throw new Error('boom')
        },
      })
    ).rejects.toThrow('boom')
    expect(events).toEqual([])
  })
})

describe('readSSELines', () => {
  it('rejects a silent open connection and cancels its reader without waiting for cancellation', async () => {
    vi.useFakeTimers()
    const cancel = vi.fn(() => new Promise<void>(() => {}))
    const reader = new ReadableStream<Uint8Array>({ cancel }).getReader()
    const rejected = vi.fn()
    const reading = readSSELines(reader, { onData: vi.fn(), idleTimeoutMs: 45_000 }).catch(rejected)
    try {
      await vi.advanceTimersByTimeAsync(45_000)
      expect(rejected).toHaveBeenCalledWith(
        expect.objectContaining({ name: 'SSEIdleTimeoutError' })
      )
      expect(cancel).toHaveBeenCalledTimes(1)
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      void reader.cancel()
      await reading
      vi.useRealTimers()
    }
  })

  it('counts keepalive comments as activity while a long tool is running', async () => {
    vi.useFakeTimers()
    let controller!: ReadableStreamDefaultController<Uint8Array>
    const stream = new ReadableStream<Uint8Array>({
      start: (value) => {
        controller = value
      },
    })
    const onData = vi.fn()
    const rejected = vi.fn()
    const reading = readSSELines(stream, { onData, idleTimeoutMs: 45_000 }).catch(rejected)
    try {
      for (let heartbeat = 0; heartbeat < 6; heartbeat++) {
        await vi.advanceTimersByTimeAsync(15_000)
        controller.enqueue(new TextEncoder().encode(': keepalive\n\n'))
        await vi.advanceTimersByTimeAsync(0)
      }
      expect(rejected).not.toHaveBeenCalled()
      expect(onData).not.toHaveBeenCalled()
      controller.enqueue(new TextEncoder().encode('data: tool finished\n\n'))
      controller.close()
      await reading
      expect(onData).toHaveBeenCalledWith('tool finished')
      expect(vi.getTimerCount()).toBe(0)
    } finally {
      vi.useRealTimers()
    }
  })

  it('skips [DONE] and blank separator lines', async () => {
    const stream = streamFromStringChunks(['data: a\n\ndata: b\n\ndata: [DONE]\n\n'])
    const lines: string[] = []
    await readSSELines(stream, {
      onData: (raw) => {
        lines.push(raw)
      },
    })
    expect(lines).toEqual(['a', 'b'])
  })

  it('preserves the raw payload verbatim (no JSON parsing)', async () => {
    const stream = streamFromStringChunks(['data: {"unterminated\n\n', 'data:no-space\n\n'])
    const lines: string[] = []
    await readSSELines(stream, {
      onData: (raw) => {
        lines.push(raw)
      },
    })
    expect(lines).toEqual(['{"unterminated', 'no-space'])
  })

  it('strips a trailing carriage return from each line', async () => {
    const stream = streamFromStringChunks(['data: one\r\n\r\ndata: two\r\n\r\n'])
    const lines: string[] = []
    await readSSELines(stream, {
      onData: (raw) => {
        lines.push(raw)
      },
    })
    expect(lines).toEqual(['one', 'two'])
  })

  it('stops early when onData returns true', async () => {
    const stream = streamFromStringChunks(['data: a\n\ndata: b\n\ndata: c\n\n'])
    const lines: string[] = []
    await readSSELines(stream, {
      onData: (raw) => {
        lines.push(raw)
        return raw === 'b'
      },
    })
    expect(lines).toEqual(['a', 'b'])
  })

  it('does not deliver any line when the signal is already aborted', async () => {
    const controller = new AbortController()
    controller.abort()
    const stream = streamFromStringChunks(['data: a\n\n'])
    const onData = vi.fn()
    await readSSELines(stream, { signal: controller.signal, onData })
    expect(onData).not.toHaveBeenCalled()
  })

  it('stops between events in the same chunk once aborted mid-stream', async () => {
    const controller = new AbortController()
    const stream = streamFromStringChunks(['data: a\n\ndata: b\n\ndata: c\n\n'])
    const lines: string[] = []
    await readSSELines(stream, {
      signal: controller.signal,
      onData: (raw) => {
        lines.push(raw)
        if (raw === 'a') controller.abort()
      },
    })
    expect(lines).toEqual(['a'])
  })

  it('ends each event once, and none where the stream ends', async () => {
    const onEventEnd = vi.fn()
    await readSSELines(streamFromStringChunks(['data: a\n\ndata: b\n', '\n']), {
      onData: () => {},
      onEventEnd,
    })
    expect(onEventEnd).toHaveBeenCalledTimes(2)
  })

  it('releases the lock for a stream source', async () => {
    const stream = streamFromStringChunks(['data: a\n\n'])
    await readSSELines(stream, { onData: () => {} })
    expect(() => stream.getReader()).not.toThrow()
  })

  it('does not release the lock for a reader source', async () => {
    const stream = streamFromStringChunks(['data: a\n\n'])
    const reader = stream.getReader()
    await readSSELines(reader, { onData: () => {} })
    expect(() => stream.getReader()).toThrow()
    reader.releaseLock()
  })

  it('releases the lock for a stream source even when onData throws', async () => {
    const stream = streamFromStringChunks(['data: a\n\n'])
    await expect(
      readSSELines(stream, {
        onData: () => {
          throw new Error('handler failed')
        },
      })
    ).rejects.toThrow('handler failed')
    expect(() => stream.getReader()).not.toThrow()
  })
})
