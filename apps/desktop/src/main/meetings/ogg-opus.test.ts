import { expect, it } from 'vitest'
import { oggCrc, OggOpusStream, opusHead, preSkipOf } from '@/main/meetings/ogg-opus'

interface ParsedPage {
  flags: number
  granule: bigint
  serial: number
  sequence: number
  packets: Uint8Array[]
}

/** Reads pages back as a decoder would, checking each page's CRC. */
function parsePages(bytes: Uint8Array): ParsedPage[] {
  const pages: ParsedPage[] = []
  let offset = 0
  while (offset < bytes.length) {
    const view = new DataView(bytes.buffer, bytes.byteOffset + offset)
    expect(new TextDecoder().decode(bytes.subarray(offset, offset + 4))).toBe('OggS')
    const count = bytes[offset + 26]
    const lacing = bytes.subarray(offset + 27, offset + 27 + count)
    const bodyLength = lacing.reduce((total, value) => total + value, 0)
    const end = offset + 27 + count + bodyLength
    const page = bytes.slice(offset, end)
    const crc = view.getUint32(22, true)
    new DataView(page.buffer).setUint32(22, 0, true)
    expect(oggCrc(page)).toBe(crc)
    const packets: Uint8Array[] = []
    let start = offset + 27 + count
    let length = 0
    for (const value of lacing) {
      length += value
      if (value < 255) {
        packets.push(bytes.slice(start, start + length))
        start += length
        length = 0
      }
    }
    pages.push({
      flags: bytes[offset + 5],
      granule: view.getBigUint64(6, true),
      serial: view.getUint32(14, true),
      sequence: view.getUint32(18, true),
      packets,
    })
    offset = end
  }
  return pages
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((total, part) => total + part.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

it('writes the headers RFC 7845 asks for, with the pre-skip and rate it was given', () => {
  const stream = new OggOpusStream(7)
  const [head, tags] = parsePages(concat(stream.begin({ preSkip: 3840, inputSampleRate: 16_000 })))
  expect(head.flags).toBe(0x02)
  expect(head.granule).toBe(0n)
  const [packet] = head.packets
  const view = new DataView(packet.buffer)
  expect(new TextDecoder().decode(packet.subarray(0, 8))).toBe('OpusHead')
  expect(packet[8]).toBe(1)
  expect(packet[9]).toBe(1)
  expect(view.getUint16(10, true)).toBe(3840)
  expect(view.getUint32(12, true)).toBe(16_000)
  expect(packet[18]).toBe(0)
  expect(new TextDecoder().decode(tags.packets[0].subarray(0, 8))).toBe('OpusTags')
  expect(tags.flags).toBe(0)
  expect([head.sequence, tags.sequence]).toEqual([0, 1])
})

it('keeps every packet whole and in order, with granules that only grow, and ends the stream', () => {
  const stream = new OggOpusStream(7)
  const written = [...stream.begin({ preSkip: 312, inputSampleRate: 16_000 })]
  const sent: Uint8Array[] = []
  for (let i = 0; i < 120; i += 1) {
    // Some longer than one lacing value, as loud speech is.
    const packet = new Uint8Array(i % 7 === 0 ? 300 : 60).fill(i)
    sent.push(packet)
    written.push(...stream.add(packet, 960))
  }
  written.push(stream.end())
  const pages = parsePages(concat(written))
  const audio = pages.slice(2)
  expect(audio.flatMap((page) => page.packets)).toEqual(sent)
  const granules = audio.map((page) => page.granule)
  expect(granules).toEqual([...granules].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)))
  expect(audio.at(-1)?.granule).toBe(120n * 960n)
  expect(audio.at(-1)?.flags).toBe(0x04)
  expect(audio.slice(0, -1).every((page) => page.flags === 0)).toBe(true)
  expect(new Set(pages.map((page) => page.serial))).toEqual(new Set([7]))
  expect(pages.map((page) => page.sequence)).toEqual(pages.map((_, index) => index))
})

it('never puts more than 255 lacing values on a page', () => {
  const stream = new OggOpusStream(1)
  const written = [...stream.begin({ preSkip: 312, inputSampleRate: 16_000 })]
  for (let i = 0; i < 40; i += 1) written.push(...stream.add(new Uint8Array(2_000), 960))
  written.push(stream.end())
  for (const page of parsePages(concat(written))) {
    const lacing = page.packets.reduce(
      (total, packet) => total + Math.floor(packet.length / 255) + 1,
      0
    )
    expect(lacing).toBeLessThanOrEqual(255)
  }
})

it('takes the pre-skip from an encoder description that is an OpusHead, and nothing else', () => {
  expect(preSkipOf(opusHead({ preSkip: 3840, inputSampleRate: 48_000 }))).toBe(3840)
  expect(preSkipOf(undefined)).toBeNull()
  expect(preSkipOf(new Uint8Array(19))).toBeNull()
  const wrongVersion = opusHead({ preSkip: 3840, inputSampleRate: 48_000 })
  wrongVersion[8] = 2
  expect(preSkipOf(wrongVersion)).toBeNull()
  expect(preSkipOf(opusHead({ preSkip: 3840, inputSampleRate: 48_000 }).subarray(0, 18))).toBeNull()
})
