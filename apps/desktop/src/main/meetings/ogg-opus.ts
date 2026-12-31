/**
 * Ogg Opus (RFC 7845) for a meeting track the recorder page encoded: one logical stream, its two
 * header pages, then audio pages of whole packets. Pure, so it can be checked byte for byte.
 */

/** Opus always counts time at 48 kHz, whatever rate went in. */
export const OPUS_GRANULE_RATE = 48_000
/** libopus' look-ahead at 48 kHz, for an encoder that did not say its own. */
export const DEFAULT_PRE_SKIP = 312
const OPUS_HEAD_MAGIC = 'OpusHead'
const OPUS_TAGS_MAGIC = 'OpusTags'
const VENDOR = 'Sim Desktop'
/** About a second of 20 ms packets per page keeps the page overhead under 1 kbit/s. */
const PACKETS_PER_PAGE = 50
const MAX_SEGMENTS = 255

const FLAG_BOS = 0x02
const FLAG_EOS = 0x04

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let r = i << 24
    for (let bit = 0; bit < 8; bit++) r = r & 0x80000000 ? (r << 1) ^ 0x04c11db7 : r << 1
    table[i] = r >>> 0
  }
  return table
})()

/** Ogg's CRC-32: polynomial 0x04C11DB7, no reflection, initial and final value 0. */
export function oggCrc(bytes: Uint8Array): number {
  let crc = 0
  for (const byte of bytes) crc = ((crc << 8) ^ CRC_TABLE[((crc >>> 24) ^ byte) & 0xff]) >>> 0
  return crc
}

/**
 * The pre-skip an encoder's `decoderConfig.description` names. WebCodecs' Opus registration says
 * a description, when there is one, is an Identification Header (RFC 7845 §5.1); anything else is
 * not one, and says nothing.
 */
export function preSkipOf(description: Uint8Array | null | undefined): number | null {
  if (!description || description.length < 19) return null
  const magic = new TextDecoder().decode(description.subarray(0, 8))
  if (magic !== OPUS_HEAD_MAGIC || description[8] !== 1) return null
  return new DataView(description.buffer, description.byteOffset, description.length).getUint16(
    10,
    true
  )
}

/** The Identification Header: version 1, mono, channel mapping 0. */
export function opusHead({
  preSkip,
  inputSampleRate,
}: {
  preSkip: number
  inputSampleRate: number
}): Uint8Array {
  const head = new Uint8Array(19)
  head.set(new TextEncoder().encode(OPUS_HEAD_MAGIC), 0)
  const view = new DataView(head.buffer)
  head[8] = 1
  head[9] = 1
  view.setUint16(10, preSkip, true)
  view.setUint32(12, inputSampleRate, true)
  view.setInt16(16, 0, true)
  head[18] = 0
  return head
}

/** The Comment Header, with no comments. */
function opusTags(): Uint8Array {
  const vendor = new TextEncoder().encode(VENDOR)
  const tags = new Uint8Array(8 + 4 + vendor.length + 4)
  tags.set(new TextEncoder().encode(OPUS_TAGS_MAGIC), 0)
  const view = new DataView(tags.buffer)
  view.setUint32(8, vendor.length, true)
  tags.set(vendor, 12)
  view.setUint32(12 + vendor.length, 0, true)
  return tags
}

function lacing(length: number): number[] {
  const values = new Array<number>(Math.floor(length / 255)).fill(255)
  values.push(length % 255)
  return values
}

/** One page of whole packets. */
function oggPage({
  serial,
  sequence,
  granule,
  flags,
  packets,
}: {
  serial: number
  sequence: number
  granule: bigint
  flags: number
  packets: readonly Uint8Array[]
}): Uint8Array {
  const segments = packets.flatMap((packet) => lacing(packet.length))
  if (segments.length > MAX_SEGMENTS) throw new Error('Too many packets for one Ogg page')
  const bodyLength = packets.reduce((total, packet) => total + packet.length, 0)
  const page = new Uint8Array(27 + segments.length + bodyLength)
  const view = new DataView(page.buffer)
  page.set(new TextEncoder().encode('OggS'), 0)
  page[4] = 0
  page[5] = flags
  view.setBigUint64(6, granule, true)
  view.setUint32(14, serial, true)
  view.setUint32(18, sequence, true)
  view.setUint32(22, 0, true)
  page[26] = segments.length
  page.set(segments, 27)
  let offset = 27 + segments.length
  for (const packet of packets) {
    page.set(packet, offset)
    offset += packet.length
  }
  view.setUint32(22, oggCrc(page), true)
  return page
}

/**
 * Turns packets into pages as they come. Each call returns the pages it completed, so a caller can
 * write them away and keep at most one page of packets in memory.
 */
export class OggOpusStream {
  private sequence = 0
  /** Every sample of every packet so far, at 48 kHz, priming included as RFC 7845 counts it. */
  private granule = 0n
  private pending: Uint8Array[] = []
  private pendingSegments = 0
  private started = false

  constructor(private readonly serial: number) {}

  /** The two header pages; only once, before any audio. */
  begin(head: { preSkip: number; inputSampleRate: number }): Uint8Array[] {
    if (this.started) throw new Error('The Ogg stream has already begun')
    this.started = true
    return [this.page(0n, FLAG_BOS, [opusHead(head)]), this.page(0n, 0, [opusTags()])]
  }

  /** How much has been added, at 48 kHz. */
  get samples(): bigint {
    return this.granule
  }

  /** Adds a packet of `samples48k` samples; returns any page it completed. */
  add(packet: Uint8Array, samples48k: number): Uint8Array[] {
    if (!this.started) throw new Error('The Ogg stream has not begun')
    const segments = lacing(packet.length).length
    const out: Uint8Array[] = []
    if (this.pendingSegments + segments > MAX_SEGMENTS) out.push(this.drain(0))
    this.pending.push(packet)
    this.pendingSegments += segments
    this.granule += BigInt(samples48k)
    if (this.pending.length >= PACKETS_PER_PAGE) out.push(this.drain(0))
    return out
  }

  /** The last page, marked as the end of the stream. */
  end(): Uint8Array {
    if (!this.started) throw new Error('The Ogg stream has not begun')
    return this.drain(FLAG_EOS)
  }

  private drain(flags: number): Uint8Array {
    const packets = this.pending
    this.pending = []
    this.pendingSegments = 0
    return this.page(this.granule, flags, packets)
  }

  private page(granule: bigint, flags: number, packets: readonly Uint8Array[]): Uint8Array {
    return oggPage({ serial: this.serial, sequence: this.sequence++, granule, flags, packets })
  }
}
