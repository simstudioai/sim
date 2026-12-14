/**
 * Idle-bounded reads of agent response bodies: a body that stops sending fails instead of holding
 * its caller forever, whether its socket closes or not.
 *
 * @packageDocumentation
 */

/** A file body stalled this long fails, as E2B's `streamIdleTimeoutMs` does. */
const FILE_STREAM_IDLE_MS = 120_000

/** Reads the next chunk, failing with `onIdle()` (after cancelling) when none arrives in time. */
async function readWithin<T>(
  reader: ReadableStreamDefaultReader<T>,
  idleMs: number,
  onIdle: () => Error
): Promise<ReadableStreamReadResult<T>> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const idle = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      void reader.cancel().catch(() => {})
      reject(onIdle())
    }, idleMs)
  })
  try {
    return await Promise.race([reader.read(), idle])
  } finally {
    clearTimeout(timer)
  }
}

/** A reader's chunks, failing with `onIdle()` when one takes longer than `idleMs`. */
export async function* chunksWithin(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  idleMs: number,
  onIdle: () => Error
): AsyncGenerator<Uint8Array, void, undefined> {
  while (true) {
    const { value, done } = await readWithin(reader, idleMs, onIdle)
    if (done) return
    yield value
  }
}

/**
 * Wraps a file body so it errors unless exactly `expectedBytes` arrive, and when no chunk arrives
 * for {@link FILE_STREAM_IDLE_MS}. Cancelling the wrapper cancels the request.
 */
export function checkedFileBody(
  body: ReadableStream<Uint8Array>,
  expectedBytes: number
): ReadableStream<Uint8Array> {
  const reader = body.getReader()
  let received = 0
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { value, done } = await readWithin(
        reader,
        FILE_STREAM_IDLE_MS,
        () => new Error('Sandbox agent file read stalled')
      )
      if (done) {
        if (received !== expectedBytes) {
          controller.error(new Error('Sandbox agent file read was truncated'))
        } else {
          controller.close()
        }
        return
      }
      received += value.byteLength
      if (received > expectedBytes) {
        await reader.cancel()
        controller.error(new Error('Sandbox agent sent more bytes than the file held'))
        return
      }
      controller.enqueue(value)
    },
    cancel(reason) {
      return reader.cancel(reason)
    },
  })
}
