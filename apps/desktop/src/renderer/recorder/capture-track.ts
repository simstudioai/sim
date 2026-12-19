import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { connectSpeech } from '@sim/speech-protocol'
import { type AudioSource, openAudioSource } from '@/renderer/recorder/audio-source'
import { ChunkPlacer } from '@/renderer/recorder/audio-timeline'
import { SpeechTrack } from '@/renderer/recorder/speech-track'
import { type CapturePageApi, MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'
import type { MeetingClock } from '@/shared/meeting-clock'

/** How long to keep trying for sound that stopped, as it does while a headset is swapped. */
const GIVE_UP_MS = 15_000
const RETRY_MS = 500
const MAX_RETRY_MS = 3_000

/** An input as `enumerateDevices` lists it: its `default` entry shares the real device's group. */
type AudioInput = Pick<MediaDeviceInfo, 'deviceId' | 'groupId'>

/** Whether a microphone is the one to hear: the chosen one while it is there, else the Mac's default. */
function isWanted(
  heard: AudioSource['device'],
  inputs: AudioInput[],
  chosen: string | null
): boolean {
  if (chosen && inputs.some(({ deviceId }) => deviceId === chosen)) return heard.deviceId === chosen
  return heard.groupId === inputs.find(({ deviceId }) => deviceId === 'default')?.groupId
}

/** One side of the meeting: its sound, and the lines made of it. */
export class CaptureTrack {
  private source: AudioSource | null = null
  private opening = false
  /** The source last let go of for another microphone, whose ending is no loss of sound. */
  private leaving: AudioSource | null = null
  /** Until that source has handed on the last of its sound. */
  private closing: Promise<void> | null = null
  /**
   * A chosen microphone that would not open. It is tried again once it is unplugged and back, or
   * chosen again, not on every change of devices.
   */
  private refused: string | null = null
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
    private microphone: string | null
  ) {}

  /** Opens its sound, unless it is open or being opened already. */
  async open(): Promise<void> {
    if (this.source || this.opening || this.over) return
    this.opening = true
    const events = {
      onSound: (samples: Int16Array) => {
        const durationMs = (samples.length / MEETING_SAMPLE_RATE) * 1_000
        this.speech?.push(samples, this.placer.place(durationMs, this.clock.now()))
      },
      onEnded: () => {
        if (this.over || source === this.leaving) return
        this.source = null
        this.retries = { since: performance.now(), count: 0 }
        this.lose()
      },
    }
    const chosen = this.microphone
    let source: AudioSource | null = null
    try {
      // A chosen microphone that is unplugged, or will not open, gives way to the Mac's default.
      source = await openAudioSource(this.track, events, this.wanted()).catch((error: unknown) => {
        if (this.wanted() === null) throw error
        this.refused = chosen
        return openAudioSource(this.track, events, null)
      })
    } catch {
      // Told apart from success below: there is no source.
    }
    this.opening = false
    if (this.over) void source?.close()
    else if (source) {
      this.hear(source)
      // Chosen while it was being opened.
      if (chosen !== this.microphone) void this.reopen()
    } else this.lose()
  }

  /** Hears it through another microphone from now on, at once if it is being heard. */
  switchMicrophone(microphone: string | null): void {
    this.microphone = microphone
    this.refused = null
    if (this.source) void this.reopen()
    else if (!this.retries) void this.open()
  }

  /** Moves to the microphone it should now be heard through, if the devices there are changed it. */
  devicesChanged(inputs: AudioInput[]): void {
    if (!inputs.some(({ deviceId }) => deviceId === this.refused)) this.refused = null
    if (this.source && !isWanted(this.source.device, inputs, this.wanted())) void this.reopen()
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
    await this.closing
    this.reportGap()
    return this.speech
  }

  /** Hears it afresh, as the device to hear it through says now. A swap this quick is no gap. */
  private async reopen(): Promise<void> {
    const { source } = this
    if (!source) return
    this.source = null
    // Tried again for a while if it does not open, as sound that stopped by itself is.
    this.retries = { since: performance.now(), count: 0 }
    this.leaving = source
    this.closing = source.close()
    await this.closing
    this.closing = null
    await this.open()
  }

  /** The microphone to open: the one chosen, unless it would not open. */
  private wanted(): string | null {
    return this.microphone === this.refused ? null : this.microphone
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
