import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { connectSpeech, loudestSample } from '@sim/speech-protocol'
import type { AudioKeeper } from '@/renderer/recorder/audio-keeper'
import { type AudioSource, openAudioSource } from '@/renderer/recorder/audio-source'
import { ChunkPlacer } from '@/renderer/recorder/audio-timeline'
import type { SilenceWatch } from '@/renderer/recorder/silence'
import { SpeechTrack } from '@/renderer/recorder/speech-track'
import { type CapturePageApi, MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'
import type { MeetingClock } from '@/shared/meeting-clock'

/** How long to keep trying for sound that stopped, as it does while a headset is swapped. */
const GIVE_UP_MS = 15_000
const RETRY_MS = 500
const MAX_RETRY_MS = 3_000

/** A swap of microphones that leaves less silence than this is no gap. */
const QUICK_SWAP_MS = 1_000

/** An input as `enumerateDevices` lists it: its `default` entry shares the real device's group. */
type AudioInput = Pick<MediaDeviceInfo, 'deviceId' | 'groupId'>

/**
 * One side of the meeting: its sound, and the lines made of it. What it should hear through is
 * kept as facts (the choice, the inputs there are, the choices that would not open); every change
 * of them only asks {@link settle} to bring the sound in line, one step at a time.
 */
export class CaptureTrack {
  private source: AudioSource | null = null
  /** The microphone the source was opened on; null is the Mac's default. */
  private openedOn: string | null = null
  /** The inputs as last listed; null until they are. */
  private inputs: AudioInput[] | null = null
  /** Chosen microphones that would not open, until they are unplugged and back, or chosen again. */
  private readonly failed = new Set<string>()
  /** Whether a run of {@link settle} is under way, and that run. */
  private settling = false
  private settled: Promise<void> = Promise.resolve()
  /** Something changed while settling, which must look again. */
  private dirty = false
  /** Until a source let go of has handed on the last of its sound. */
  private closing: Promise<void> | null = null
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
    private speech: SpeechTrack | null,
    /** The microphone chosen to hear it through; null is the Mac's default. */
    private microphone: string | null,
    /** The meeting's key terms as Sim last gave them; null until it has. */
    private readonly keyterms: () => readonly string[] | null,
    /** What keeps its audio for Sim, when the organization has meetings transcribed again. */
    private readonly keeper: AudioKeeper | null = null,
    /** What tells when the meeting is heard as nothing. */
    private readonly silence: SilenceWatch | null = null
  ) {}

  /** Opens its sound, unless it is open or being opened already. */
  open(): Promise<void> {
    return this.settle()
  }

  /** Hears it through this microphone from now on; picking one that would not open tries it again. */
  switchMicrophone(microphone: string | null): void {
    this.microphone = microphone
    if (microphone) this.failed.delete(microphone)
    void this.settle()
  }

  /** Follows the inputs there are now. */
  devicesChanged(inputs: AudioInput[]): void {
    for (const deviceId of this.failed) {
      if (!inputs.some((input) => input.deviceId === deviceId)) this.failed.delete(deviceId)
    }
    this.inputs = inputs
    void this.settle()
  }

  /** Has what transcribes it try for speech-to-text again at once, if it had given up saying so. */
  retryTranscription(): void {
    this.speech?.retry()
  }

  /** Has what transcribes it listen for the meeting's key terms as they are now. */
  applyKeyterms(): void {
    this.speech?.applyKeyterms()
  }

  /** Settles what is being said right now. */
  async flush(): Promise<void> {
    await this.speech?.flush()
  }

  /**
   * Stops hearing for good, and hands over what was transcribing it, with all it heard. A source
   * still being opened is closed once it is.
   */
  async release(): Promise<SpeechTrack | null> {
    this.over = true
    await this.closing
    const { source } = this
    this.source = null
    if (source) await this.close(source)
    this.reportGap()
    return this.speech
  }

  /** Lets go of a source; one that fails to close has nothing more to hand on. */
  private async close(source: AudioSource): Promise<void> {
    try {
      await source.close()
    } catch {}
  }

  /** Brings the sound in line with the facts, one run at a time. */
  private settle(): Promise<void> {
    this.dirty = true
    if (!this.settling) this.settled = this.run()
    return this.settled
  }

  /** The steps that bring it in line, the last of them once nothing more changed meanwhile. */
  private async run(): Promise<void> {
    this.settling = true
    try {
      while (this.dirty && !this.over) {
        this.dirty = false
        const target = this.target()
        const { source } = this
        if (source && this.isOn(source, target)) continue
        if (source) {
          this.source = null
          this.silentFromMs ??= this.clock.now()
          // A switch that does not open is tried again for a while, as lost sound is.
          this.retries ??= { since: performance.now(), count: 0 }
          this.closing = this.close(source)
          await this.closing
          this.closing = null
          if (this.over) return
        }
        let opened: AudioSource | null = null
        /** Whether its sound belongs to this meeting: not once it opened after the track let go. */
        let heard = true
        const events = {
          onSound: (samples: Int16Array) => {
            if (!heard) return
            const durationMs = (samples.length / MEETING_SAMPLE_RATE) * 1_000
            const startMs = this.placer.place(durationMs, this.clock.now())
            const loudest = loudestSample(samples)
            this.speech?.push(samples, startMs, loudest)
            this.keeper?.push(samples, startMs)
            this.silence?.hear(this.track, loudest, startMs + durationMs)
          },
          onEnded: () => {
            if (this.over || !opened || opened !== this.source) return
            this.source = null
            this.retries = { since: performance.now(), count: 0 }
            this.lose()
          },
        }
        opened = await openAudioSource(this.track, events, target).catch(() => null)
        if (this.over) {
          heard = false
          await opened?.close()
          return
        }
        if (opened) {
          this.openedOn = target
          this.hear(opened)
        } else if (target !== null) {
          this.failed.add(target)
          this.dirty = true
        } else {
          this.lose()
        }
      }
    } finally {
      this.settling = false
    }
  }

  /** The microphone to hear through: the one chosen while it is there and opens, else the default. */
  private target(): string | null {
    const chosen = this.microphone
    if (!chosen || this.failed.has(chosen)) return null
    const listed = !this.inputs || this.inputs.some(({ deviceId }) => deviceId === chosen)
    return listed ? chosen : null
  }

  private isOn(source: AudioSource, target: string | null): boolean {
    if (target !== null) return this.openedOn === target
    const fallback = this.inputs?.find(({ deviceId }) => deviceId === 'default')
    // A chosen microphone that is also the default already is it.
    if (!fallback) return this.openedOn === null
    return fallback.groupId === source.device.groupId
  }

  private hear(source: AudioSource): void {
    this.source = source
    this.retries = null
    const silentFromMs = this.silentFromMs
    if (silentFromMs !== null && this.clock.now() - silentFromMs < QUICK_SWAP_MS) {
      this.silentFromMs = null
    }
    this.reportGap()
    this.placer = new ChunkPlacer()
    this.speech ??= new SpeechTrack({
      track: this.track,
      openSession: (track) => this.api.openSpeechSession(track),
      connect: connectSpeech,
      emit: (event) => this.api.send(event),
      keyterms: this.keyterms,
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
