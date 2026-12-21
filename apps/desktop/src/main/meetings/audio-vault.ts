/**
 * Keeps a meeting's audio on this Mac only until Sim has it: one Ogg Opus file per track of each
 * capture, encrypted as it is written with a key that lives in this process alone. A crash or a
 * quit leaves files nothing can read, and the next launch deletes them.
 */
import { createCipheriv, createDecipheriv, randomBytes, randomInt } from 'node:crypto'
import { type FileHandle, mkdir, open, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import {
  DEFAULT_PRE_SKIP,
  OggOpusStream,
  OPUS_GRANULE_RATE,
  preSkipOf,
} from '@/main/meetings/ogg-opus'
import { MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'

const logger = createLogger('MeetingAudioVault')

/** As much as Sim takes for one track: three hours at 24 kbit/s is about half of it. */
export const MAX_AUDIO_BYTES = 64 * 1024 * 1024
/** Room kept for the last page, so a sealed file never passes {@link MAX_AUDIO_BYTES}. */
const LAST_PAGE_ROOM = 64 * 1024
/** As many stretches of sound as Sim takes for one track. */
const MAX_SPANS = 10_000
/** However Sim's answer to the Stop goes, sealed audio is never kept longer than this. */
const KEEP_SEALED_MS = 30 * 60_000
const KEY_BYTES = 32
const NONCE_PREFIX_BYTES = 4
const NONCE_BYTES = 12
const TAG_BYTES = 16
const LENGTH_BYTES = 4

/** Where a moment of the file falls in the meeting. */
interface AudioSpan {
  fileMs: number
  meetingMs: number
}

/** A track's audio, ready to be sent. */
interface SealedAudio {
  track: DesktopMeetingTrack
  /** The Ogg file's size, which is exactly what is sent. */
  bytes: number
  durationMs: number
  timeline: AudioSpan[]
}

export interface AudioTarget {
  meetingId: string
  capture: number
}

/** A packet the recorder page encoded, as it says it. */
interface AudioPacket {
  track: DesktopMeetingTrack
  /** One run of the page's encoder; times within it count from its first sound. */
  segment: string
  data: Uint8Array
  durationUs: number
  /** The encoder's `decoderConfig.description`, with its first packet. */
  head?: Uint8Array
}

/** Where a run of the encoder's sound was heard. */
interface AudioSpanEvent {
  track: DesktopMeetingTrack
  segment: string
  segmentMs: number
  meetingMs: number
}

interface Entry {
  path: string
  key: Buffer
  noncePrefix: Buffer
  counter: bigint
  handle: Promise<FileHandle>
  /** Every write so far, in order. */
  writing: Promise<void>
  stream: OggOpusStream
  headPreSkip: number | null
  bytes: number
  state: 'open' | 'sealed' | 'failed'
  /** Where each run of the encoder starts in the file. */
  segments: Map<string, number>
  timeline: AudioSpan[]
}

const captureKey = ({ meetingId, capture }: AudioTarget) => `${meetingId}\n${capture}`

const entryKey = (target: AudioTarget, track: DesktopMeetingTrack) =>
  `${captureKey(target)}\n${track}`

/** A record: its ciphertext's length, its nonce, the ciphertext and its tag. */
function encryptRecord(entry: Entry, plain: Uint8Array): Buffer {
  const nonce = Buffer.alloc(NONCE_BYTES)
  entry.noncePrefix.copy(nonce, 0)
  nonce.writeBigUInt64BE(entry.counter, NONCE_PREFIX_BYTES)
  entry.counter += 1n
  const cipher = createCipheriv('aes-256-gcm', entry.key, nonce)
  const body = Buffer.concat([cipher.update(plain), cipher.final()])
  const length = Buffer.alloc(LENGTH_BYTES)
  length.writeUInt32BE(body.length, 0)
  return Buffer.concat([length, nonce, body, cipher.getAuthTag()])
}

export class AudioVault {
  private readonly entries = new Map<string, Entry>()
  /** Captures sealed or discarded: audio that comes late for one would open a file nothing seals. */
  private readonly ended = new Set<string>()

  constructor(private readonly dir: string) {}

  /** Deletes every file there: their keys went with the process that wrote them. */
  async wipeAll(): Promise<void> {
    const names = await readdir(this.dir).catch(() => [])
    await Promise.all(
      names.map((name) =>
        this.entriesUsing(join(this.dir, name))
          ? undefined
          : rm(join(this.dir, name), { recursive: true, force: true })
      )
    )
  }

  /** Takes a packet for the track of the capture being recorded. */
  packet(target: AudioTarget, packet: AudioPacket): void {
    const entry = this.openEntry(target, packet.track)
    if (!entry) return
    this.segmentBase(entry, packet.segment)
    const pages: Uint8Array[] = []
    if (entry.headPreSkip === null) {
      entry.headPreSkip = preSkipOf(packet.head) ?? DEFAULT_PRE_SKIP
      pages.push(
        ...entry.stream.begin({
          preSkip: entry.headPreSkip,
          inputSampleRate: MEETING_SAMPLE_RATE,
        })
      )
    }
    const samples = Math.round((packet.durationUs * OPUS_GRANULE_RATE) / 1_000_000)
    pages.push(...entry.stream.add(packet.data, samples))
    this.write(target, packet.track, entry, pages)
  }

  /** Notes where a run of the encoder's sound was heard. */
  span(target: AudioTarget, span: AudioSpanEvent): void {
    const entry = this.openEntry(target, span.track)
    if (!entry) return
    const fileMs = this.segmentBase(entry, span.segment) + span.segmentMs
    const { timeline } = entry
    while (timeline.length > 0 && (timeline.at(-1)?.fileMs ?? 0) >= fileMs) timeline.pop()
    timeline.push({ fileMs: Math.round(fileMs), meetingMs: Math.round(span.meetingMs) })
    if (timeline.length > MAX_SPANS) this.fail(target, span.track, 'Too many stretches of sound')
  }

  /** Gives up on a track of a capture, or on both: nothing of it will be sent. */
  fail(target: AudioTarget, track: DesktopMeetingTrack | null, reason: string): void {
    for (const each of track ? [track] : (['me', 'others'] as const)) {
      const key = entryKey(target, each)
      const entry = this.entries.get(key)
      if (entry?.state === 'failed') continue
      logger.warn('Meeting audio was given up', { track: each, reason })
      if (entry) void this.destroy(key, entry)
      // Remembered, so that what comes for it later starts no new file.
      this.entries.set(key, this.failedEntry())
    }
  }

  /**
   * Ends both tracks of a capture: nothing more is written to them, and they are deleted within
   * {@link KEEP_SEALED_MS} whether or not Sim is ever reached.
   */
  async seal(target: AudioTarget): Promise<void> {
    this.ended.add(captureKey(target))
    const expiry = setTimeout(
      () => void this.discard(target.meetingId, target.capture),
      KEEP_SEALED_MS
    )
    expiry.unref?.()
    await Promise.all(
      (['me', 'others'] as const).map(async (track) => {
        const entry = this.entries.get(entryKey(target, track))
        if (entry?.state !== 'open') return
        entry.state = 'sealed'
        const last = entry.headPreSkip === null ? null : entry.stream.end()
        entry.writing = entry.writing.then(async () => {
          const handle = await entry.handle
          if (last) {
            const record = encryptRecord(entry, last)
            await handle.write(record)
            entry.bytes += last.length
          }
          await handle.close()
        })
        await entry.writing.catch((error: unknown) =>
          this.fail(target, track, getErrorMessage(error))
        )
      })
    )
  }

  /** The tracks of a capture there is audio of, sealed and ready to send. */
  tracksFor(target: AudioTarget): { track: DesktopMeetingTrack; bytes: number }[] {
    return (['me', 'others'] as const).flatMap((track) => {
      const audio = this.sealed(target, track)
      return audio ? [{ track, bytes: audio.bytes }] : []
    })
  }

  sealed(target: AudioTarget, track: DesktopMeetingTrack): SealedAudio | null {
    const entry = this.entries.get(entryKey(target, track))
    if (entry?.state !== 'sealed' || entry.headPreSkip === null) return null
    const granuleMs =
      (Number(entry.stream.samples) - entry.headPreSkip) / (OPUS_GRANULE_RATE / 1_000)
    const durationMs = Math.max(0, Math.round(granuleMs))
    if (durationMs === 0) return null
    return { track, bytes: entry.bytes, durationMs, timeline: [...entry.timeline] }
  }

  /** The file's Ogg bytes, a page at a time; fails on any page that is not as it was written. */
  async *read(target: AudioTarget, track: DesktopMeetingTrack): AsyncGenerator<Uint8Array> {
    const entry = this.entries.get(entryKey(target, track))
    if (entry?.state !== 'sealed') throw new Error('No sealed audio for this track')
    await entry.writing
    const handle = await open(entry.path, 'r')
    try {
      let position = 0
      let total = 0
      const header = Buffer.alloc(LENGTH_BYTES + NONCE_BYTES)
      for (;;) {
        const { bytesRead } = await handle.read(header, 0, header.length, position)
        if (bytesRead === 0) break
        if (bytesRead < header.length) throw new Error('The audio file is cut short')
        const length = header.readUInt32BE(0)
        // Checked before that much is allocated, as a file changed on disk could claim any length.
        if (total + length > entry.bytes) {
          throw new Error('The audio file is not as it was written')
        }
        const nonce = header.subarray(LENGTH_BYTES)
        const body = Buffer.alloc(length + TAG_BYTES)
        const read = await handle.read(body, 0, body.length, position + header.length)
        if (read.bytesRead < body.length) throw new Error('The audio file is cut short')
        const decipher = createDecipheriv('aes-256-gcm', entry.key, nonce)
        decipher.setAuthTag(body.subarray(length))
        const plain = Buffer.concat([decipher.update(body.subarray(0, length)), decipher.final()])
        total += plain.length
        position += header.length + body.length
        yield plain
      }
      if (total !== entry.bytes) throw new Error('The audio file is not as it was written')
    } finally {
      await handle.close()
    }
  }

  /** Deletes a meeting's audio, of one capture or all of them, and forgets its keys. */
  async discard(meetingId: string, capture?: number): Promise<void> {
    if (capture !== undefined) this.ended.add(captureKey({ meetingId, capture }))
    const removing: Promise<void>[] = []
    for (const [key, entry] of this.entries) {
      const [id, entryCapture] = key.split('\n')
      if (id !== meetingId || (capture !== undefined && Number(entryCapture) !== capture)) continue
      this.ended.add(captureKey({ meetingId, capture: Number(entryCapture) }))
      removing.push(this.destroy(key, entry))
    }
    await Promise.all(removing)
  }

  /** Deletes everything this run kept, as at quit or sign-out. */
  async discardAll(): Promise<void> {
    await Promise.all([...this.entries].map(([key, entry]) => this.destroy(key, entry)))
  }

  private entriesUsing(path: string): boolean {
    for (const entry of this.entries.values()) if (entry.path === path) return true
    return false
  }

  private openEntry(target: AudioTarget, track: DesktopMeetingTrack): Entry | null {
    if (this.ended.has(captureKey(target))) return null
    const key = entryKey(target, track)
    const existing = this.entries.get(key)
    if (existing) return existing.state === 'open' ? existing : null
    const path = join(this.dir, `${generateId()}.sealed`)
    const handle = mkdir(this.dir, { recursive: true, mode: 0o700 }).then(() =>
      open(path, 'wx', 0o600)
    )
    const entry: Entry = {
      path,
      key: randomBytes(KEY_BYTES),
      noncePrefix: randomBytes(NONCE_PREFIX_BYTES),
      counter: 0n,
      handle,
      writing: handle.then(
        () => {},
        (error: unknown) => this.fail(target, track, getErrorMessage(error))
      ),
      stream: new OggOpusStream(randomInt(0, 2 ** 32 - 1)),
      headPreSkip: null,
      bytes: 0,
      state: 'open',
      segments: new Map(),
      timeline: [],
    }
    this.entries.set(key, entry)
    return entry
  }

  /**
   * Where a run of the encoder starts in the file: where the file has reached when it is first
   * heard of. A later run's own priming is decoded as sound, so its times run up to one look-ahead
   * (6.5 ms) early, far less than a word.
   */
  private segmentBase(entry: Entry, segment: string): number {
    const known = entry.segments.get(segment)
    if (known !== undefined) return known
    const base =
      entry.headPreSkip === null
        ? 0
        : Math.max(0, Number(entry.stream.samples) - entry.headPreSkip) /
          (OPUS_GRANULE_RATE / 1_000)
    entry.segments.set(segment, base)
    return base
  }

  private write(
    target: AudioTarget,
    track: DesktopMeetingTrack,
    entry: Entry,
    pages: Uint8Array[]
  ): void {
    if (pages.length === 0) return
    const size = pages.reduce((total, page) => total + page.length, 0)
    if (entry.bytes + size > MAX_AUDIO_BYTES - LAST_PAGE_ROOM) {
      this.fail(target, track, 'The audio is too long to keep')
      return
    }
    entry.bytes += size
    const records = pages.map((page) => encryptRecord(entry, page))
    entry.writing = entry.writing
      .then(async () => {
        const handle = await entry.handle
        for (const record of records) await handle.write(record)
      })
      .catch((error: unknown) => {
        if (entry.state !== 'failed') this.fail(target, track, getErrorMessage(error))
      })
  }

  private failedEntry(): Entry {
    const handle = Promise.reject<FileHandle>(new Error('Given up'))
    handle.catch(() => {})
    return {
      path: '',
      key: Buffer.alloc(0),
      noncePrefix: Buffer.alloc(0),
      counter: 0n,
      handle,
      writing: Promise.resolve(),
      stream: new OggOpusStream(0),
      headPreSkip: null,
      bytes: 0,
      state: 'failed',
      segments: new Map(),
      timeline: [],
    }
  }

  private async destroy(key: string, entry: Entry): Promise<void> {
    if (this.entries.get(key) === entry) this.entries.delete(key)
    entry.state = 'failed'
    entry.key.fill(0)
    if (!entry.path) return
    await entry.writing.catch(() => {})
    await entry.handle.then((handle) => handle.close()).catch(() => {})
    await rm(entry.path, { force: true }).catch((error: unknown) =>
      logger.warn('Could not delete meeting audio', { error: getErrorMessage(error) })
    )
  }
}
