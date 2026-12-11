import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { type AudioSource, openAudioSource } from '@/renderer/recorder/audio-source'
import { ChunkPlacer } from '@/renderer/recorder/audio-timeline'
import { connectSpeech } from '@/renderer/recorder/speech-session'
import { SpeechTrack } from '@/renderer/recorder/speech-track'
import { type CapturePageApi, MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'
import type { MeetingClock } from '@/shared/meeting-clock'

/** One side of the meeting: its sound, and the lines made of it. */
export class CaptureTrack {
  private source: AudioSource | null = null
  private speech: SpeechTrack | null = null
  private placer = new ChunkPlacer()
  /** Since when it has not been heard at all. */
  private failedAtMs: number | null = null
  /** Goes up whenever what is being opened is no longer wanted. */
  private generation = 0

  constructor(
    private readonly track: DesktopMeetingTrack,
    private readonly clock: MeetingClock,
    private readonly api: CapturePageApi
  ) {}

  async open(): Promise<void> {
    const generation = ++this.generation
    try {
      const source = await openAudioSource(this.track, {
        onSound: (samples) => {
          if (generation !== this.generation) return
          const durationMs = (samples.length / MEETING_SAMPLE_RATE) * 1_000
          this.speech?.push(samples, this.placer.place(durationMs, this.clock.now()))
        },
        onEnded: () => {
          if (generation !== this.generation) return
          this.source = null
          void this.speech?.finish()
          this.speech = null
          this.fail()
          this.api.send({ type: 'lost', track: this.track })
        },
      })
      if (generation !== this.generation) {
        source.close()
        return
      }
      this.source = source
      this.reportGap()
      this.placer = new ChunkPlacer()
      this.speech = new SpeechTrack({
        track: this.track,
        openSession: (track) => this.api.openSpeechSession(track),
        connect: connectSpeech,
        emit: (event) => this.api.send(event),
      })
    } catch {
      if (generation === this.generation) this.fail()
    }
  }

  /** Starts placing sound by the clock afresh, after it was corrected. */
  resync(): void {
    this.placer = new ChunkPlacer()
  }

  /** Settles what is being said right now. */
  async flush(): Promise<void> {
    await this.speech?.flush()
  }

  /** Stops hearing, once its last words are in. */
  async finish(): Promise<void> {
    this.generation += 1
    this.source?.close()
    this.source = null
    this.reportGap()
    await this.speech?.finish()
    this.speech = null
  }

  private fail(): void {
    this.failedAtMs ??= this.clock.now()
    this.api.send({ type: 'track', track: this.track, status: 'failed' })
  }

  private reportGap(): void {
    if (this.failedAtMs === null) return
    const startMs = Math.round(this.failedAtMs)
    const endMs = Math.round(this.clock.now())
    this.failedAtMs = null
    const { track } = this
    this.api.send({ type: 'line', line: { track, kind: 'gap', text: '', startMs, endMs } })
  }
}
