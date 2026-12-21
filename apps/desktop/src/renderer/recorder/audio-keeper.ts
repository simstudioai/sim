import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { getErrorMessage } from '@sim/utils/errors'
import { generateShortId } from '@sim/utils/id'
import {
  type CaptureEvent,
  MEETING_AUDIO_BITRATE,
  MEETING_SAMPLE_RATE,
} from '@/shared/meeting-capture'

/** Sound this far from where the last left off is another stretch of the meeting. */
const CONTIGUOUS_MS = 1
const SAMPLES_PER_MS = MEETING_SAMPLE_RATE / 1_000
/** Opus' usual packet, for an encoder that does not say. */
const PACKET_US = 20_000

function bytesOf(source: AllowSharedBufferSource | undefined): Uint8Array | undefined {
  if (!source) return undefined
  if (source instanceof ArrayBuffer || source instanceof SharedArrayBuffer)
    return new Uint8Array(source.slice(0))
  return new Uint8Array(
    source.buffer.slice(source.byteOffset, source.byteOffset + source.byteLength)
  )
}

/**
 * Encodes what one track hears, for Sim to transcribe again once the meeting stops. The main
 * process keeps the packets; this says where in the meeting each stretch of them was heard. It
 * lives as long as the page, through pauses; failing never touches what is transcribed live.
 */
export class AudioKeeper {
  private encoder: AudioEncoder | null = null
  /** This run of the encoder, which the main process places in the file as it first hears of it. */
  private readonly segment = generateShortId()
  private encodedSamples = 0
  /** Where the next sound would follow on from the last, in meeting time. */
  private nextMeetingMs: number | null = null
  private failed = false
  private finished = false

  constructor(
    private readonly track: DesktopMeetingTrack,
    private readonly emit: (event: CaptureEvent) => void
  ) {}

  /** Sound, as 16 kHz mono PCM16, heard from `meetingMs`. */
  push(samples: Int16Array, meetingMs: number): void {
    if (this.failed || this.finished || samples.length === 0) return
    try {
      const encoder = this.open()
      const { track, segment } = this
      if (this.nextMeetingMs === null || Math.abs(meetingMs - this.nextMeetingMs) > CONTIGUOUS_MS) {
        const segmentMs = this.encodedSamples / SAMPLES_PER_MS
        this.emit({ type: 'audio-span', track, segment, segmentMs, meetingMs })
      }
      this.nextMeetingMs = meetingMs + samples.length / SAMPLES_PER_MS
      const data = new AudioData({
        format: 's16',
        sampleRate: MEETING_SAMPLE_RATE,
        numberOfChannels: 1,
        numberOfFrames: samples.length,
        timestamp: Math.round((this.encodedSamples / MEETING_SAMPLE_RATE) * 1_000_000),
        // A copy on its own ArrayBuffer: WebCodecs takes no view of a shared one.
        data: new Int16Array(samples),
      })
      this.encodedSamples += samples.length
      try {
        encoder.encode(data)
      } finally {
        data.close()
      }
    } catch (error) {
      this.fail(error)
    }
  }

  /**
   * Hands on everything encoded so far; it may go on afterwards, as after a pause. The encoder
   * pads its last packet, so what follows lands up to one packet (20 ms) late in the file for each
   * pause this page lived through; a longer pause closes the page, and the next one starts afresh.
   */
  async flush(): Promise<void> {
    if (!this.encoder || this.failed) return
    try {
      await this.encoder.flush()
    } catch (error) {
      this.fail(error)
    }
  }

  /** Hands on the last of it, and is over. */
  async finish(): Promise<void> {
    await this.flush()
    this.finished = true
    this.close()
  }

  private open(): AudioEncoder {
    if (this.encoder) return this.encoder
    let first = true
    const encoder = new AudioEncoder({
      output: (chunk, metadata) => {
        if (this.failed) return
        const data = new Uint8Array(chunk.byteLength)
        chunk.copyTo(data)
        const head = first ? bytesOf(metadata?.decoderConfig?.description) : undefined
        first = false
        this.emit({
          type: 'audio',
          track: this.track,
          segment: this.segment,
          data,
          durationUs: chunk.duration ?? PACKET_US,
          ...(head ? { head } : {}),
        })
      },
      error: (error) => this.fail(error),
    })
    encoder.configure({
      codec: 'opus',
      sampleRate: MEETING_SAMPLE_RATE,
      numberOfChannels: 1,
      bitrate: MEETING_AUDIO_BITRATE,
    })
    this.encoder = encoder
    return encoder
  }

  private fail(error: unknown): void {
    if (this.failed) return
    this.failed = true
    this.close()
    this.emit({ type: 'audio-failed', track: this.track, reason: getErrorMessage(error) })
  }

  private close(): void {
    const { encoder } = this
    this.encoder = null
    if (encoder && encoder.state !== 'closed') encoder.close()
  }
}
