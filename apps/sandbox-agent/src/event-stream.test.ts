import { describe, expect, it } from 'vitest'
import { processEventStream } from '@/event-stream'
import { ProcessRecord, type RecordedEvent } from '@/processes'

describe('processEventStream', () => {
  it('serializes only what the reader pulls, not the whole retained log', async () => {
    const record = new ProcessRecord('key', 'fingerprint')
    record.emit({ type: 'started', pid: 1 })
    for (let index = 0; index < 2_000; index++) {
      record.emit({ type: 'stdout', data: 'x'.repeat(1024) })
    }
    let highestRead = -1
    const tracked = new Proxy(record.events, {
      get(target, property, receiver) {
        if (typeof property === 'string' && /^\d+$/.test(property)) {
          highestRead = Math.max(highestRead, Number(property))
        }
        return Reflect.get(target, property, receiver)
      },
    }) satisfies RecordedEvent[]
    Object.defineProperty(record, 'events', { value: tracked })

    const reader = processEventStream(record, 0).getReader()
    const { value } = await reader.read()
    await reader.cancel()

    expect(value?.length).toBeLessThanOrEqual(80 * 1024)
    expect(highestRead).toBeGreaterThanOrEqual(0)
    expect(highestRead).toBeLessThan(100)
  })

  it('ends after the terminal event when replaying a finished record', async () => {
    const record = new ProcessRecord('key', 'fingerprint')
    record.emit({ type: 'started', pid: 1 })
    record.emit({ type: 'exit', exitCode: 0 })
    const text = await new Response(processEventStream(record, 1)).text()
    expect(text).toBe('{"type":"exit","exitCode":0,"seq":1}\n')
  })
})
