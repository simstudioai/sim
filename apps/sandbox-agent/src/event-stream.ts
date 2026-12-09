import { encodeNdjson, SANDBOX_AGENT_HEARTBEAT_MS } from '@sim/sandbox-agent-protocol'
import type { ProcessRecord } from '@/processes'

/** Most NDJSON text one pull serializes; the stream holds at most about this much per reader. */
const MAX_BATCH_CHARS = 64 * 1024

const encoder = new TextEncoder()
const HEARTBEAT = encoder.encode(encodeNdjson({ type: 'heartbeat' }))

/**
 * A record's events from `from` onward as NDJSON, ending after `exit` or `rejected`. Pull-based:
 * the next batch is serialized only when the consumer (the HTTP socket) asks for it, so a slow
 * or stalled reader costs a cursor into the shared event log, never a growing copy of it. A
 * heartbeat goes out whenever the process is quiet for {@link SANDBOX_AGENT_HEARTBEAT_MS}.
 */
export function processEventStream(
  record: ProcessRecord,
  from: number
): ReadableStream<Uint8Array> {
  let cursor = from
  let cancelled = false
  return new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        while (cursor >= record.events.length && !record.finished) {
          const woke = await record.waitForEvents(cursor, SANDBOX_AGENT_HEARTBEAT_MS)
          if (cancelled) return
          if (!woke) {
            controller.enqueue(HEARTBEAT)
            return
          }
        }
        let batch = ''
        while (cursor < record.events.length && batch.length < MAX_BATCH_CHARS) {
          const event = record.events[cursor]
          cursor += 1
          batch += encodeNdjson(event)
          if (event.type === 'exit' || event.type === 'rejected') {
            controller.enqueue(encoder.encode(batch))
            controller.close()
            return
          }
        }
        if (batch) controller.enqueue(encoder.encode(batch))
        else controller.close()
      },
      cancel() {
        cancelled = true
      },
    },
    { highWaterMark: 0 }
  )
}
