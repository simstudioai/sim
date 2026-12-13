import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { type AudioSource, openAudioSource } from '@/renderer/recorder/audio-source'
import { ChunkPlacer } from '@/renderer/recorder/audio-timeline'
import { connectSpeech } from '@/renderer/recorder/speech-session'
import { SpeechTrack } from '@/renderer/recorder/speech-track'
import { type CapturePageApi, MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'
import type { MeetingClock } from '@/shared/meeting-clock'

/** How long to keep trying for sound that stopped, as it does while a headset is swapped. */
const GIVE_UP_MS = 15_000
const RETRY_MS = 500
const MAX_RETRY_MS = 3_000

/** One side of the meeting: its sound, and the lines made of it. */
export class CaptureTrack {
  private source: AudioSource | null = null
  private opening = false
  private over = false
  private placer = new ChunkPlacer()
  /** The meeting time since which nothing has been heard. */
  private silentFromMs: number | null = null
  /** The tries to get sound back that stopped by itself; null when it never began or is given up. */
  private retries: { since: number; count: number } | null = null

  constructor(
    private readonly track: DesktopMeetingTrack,
    private readonly clock: MeetingClock,
    private readonly api: CapturePageApi,
    /** What was transcribing this track until a moment ago, if it can simply go on. */
    private speech: SpeechTrack | null
  ) {}

  /** Opens its sound, unless it is open or being opened already. */
  async open(): Promise<void> {
    if (this.source || this.opening || this.over) return
    this.opening = true
    let source: AudioSource | null = null
    try {
      source = await openAudioSource(this.track, {
        onSound: (samples) => {
          const durationMs = (samples.length / MEETING_SAMPLE_RATE) * 1_000
          this.speech?.push(samples, this.placer.place(durationMs, this.clock.now()))
        },
        onEnded: () => {
          if (this.over) return
          this.source = null
          this.retries = { since: performance.now(), count: 0 }
          this.lose()
        },
      })
    } catch {
      // Told apart from success below: there is no source.
    }
    this.opening = false
    if (this.over) void source?.close()
    else if (source) this.hear(source)
    else this.lose()
  }

  /** Settles what is being said right now. */
  async flush(): Promise<void> {
    await this.speech?.flush()
  }

  /** Stops hearing for good, and hands over what was transcribing it, with all it heard. */
  async release(): Promise<SpeechTrack | null> {
    this.over = true
    const { source } = this
    this.source = null
    await source?.close()
    this.reportGap()
    return this.speech
  }

  private hear(source: AudioSource): void {
    this.source = source
    this.retries = null
    this.reportGap()
    this.placer = new ChunkPlacer()
    this.speech ??= new SpeechTrack({
      track: this.track,
      openSession: (track) => this.api.openSpeechSession(track),
      connect: connectSpeech,
      emit: (event) => this.api.send(event),
    })
    this.speech.report()
  }

  /** There is no sound: it stopped, or could not be had. */
  private lose(): void {
    this.silentFromMs ??= this.clock.now()
    const { retries } = this
    if (retries && performance.now() - retries.since < GIVE_UP_MS) {
      const retryInMs = Math.min(RETRY_MS * 2 ** retries.count++, MAX_RETRY_MS)
      this.api.send({ type: 'track', track: this.track, status: 'starting' })
      this.api.send({ type: 'lost', track: this.track, retryInMs })
      return
    }
    this.retries = null
    void this.speech?.finish()
    this.speech = null
    this.api.send({ type: 'track', track: this.track, status: 'failed' })
  }

  private reportGap(): void {
    if (this.silentFromMs === null) return
    const startMs = Math.round(this.silentFromMs)
    const endMs = Math.round(this.clock.now())
    this.silentFromMs = null
    const { track } = this
    this.api.send({ type: 'line', line: { track, kind: 'gap', text: '', startMs, endMs } })
  }
}
