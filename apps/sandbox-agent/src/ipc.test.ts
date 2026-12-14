import { describe, expect, it } from 'vitest'
import {
  CreditGate,
  encodeFrame,
  FRAME_KIND,
  FrameDecoder,
  INITIAL_CREDIT_BYTES,
  InboundStream,
  MAX_FRAME_PAYLOAD_BYTES,
} from '@/ipc'

describe('FrameDecoder', () => {
  it('reassembles frames split at every byte boundary', () => {
    const wire = new Uint8Array([
      ...encodeFrame(FRAME_KIND.data, 7, new Uint8Array([1, 2, 3])),
      ...encodeFrame(FRAME_KIND.end, 7),
    ])
    const decoder = new FrameDecoder()
    const frames = [...wire].flatMap((byte) => decoder.push(Uint8Array.of(byte)))
    expect(frames.map((frame) => [frame.kind, frame.id, [...frame.payload]])).toEqual([
      [FRAME_KIND.data, 7, [1, 2, 3]],
      [FRAME_KIND.end, 7, []],
    ])
  })

  it('refuses a header announcing more than the payload limit before buffering it', () => {
    const header = new Uint8Array(9)
    new DataView(header.buffer).setUint32(0, MAX_FRAME_PAYLOAD_BYTES + 1)
    expect(() => new FrameDecoder().push(header)).toThrow('payload limit')
  })
})

describe('InboundStream', () => {
  it('rejects data beyond the credit the sender was granted', () => {
    const inbound = new InboundStream(
      () => {},
      () => {}
    )
    expect(inbound.push(new Uint8Array(INITIAL_CREDIT_BYTES))).toBe(true)
    expect(inbound.push(new Uint8Array(1))).toBe(false)
  })

  it('never queues an empty data frame, which carries no credit cost', async () => {
    const inbound = new InboundStream(
      () => {},
      () => {}
    )
    for (let index = 0; index < 3; index++) inbound.push(new Uint8Array(0))
    inbound.push(Uint8Array.of(1))
    inbound.end()
    const chunks: Uint8Array[] = []
    for await (const chunk of inbound.stream) chunks.push(chunk)
    expect(chunks.map((chunk) => [...chunk])).toEqual([[1]])
  })
})

describe('CreditGate', () => {
  it('caps credit at the window however much a peer grants', async () => {
    const gate = new CreditGate()
    gate.grant(2 ** 32 - 1)
    expect(await gate.acquire(Number.MAX_SAFE_INTEGER)).toBe(INITIAL_CREDIT_BYTES)
  })
})
