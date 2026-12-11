import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'

/** A track macOS will not let Sim hear opens as usual and then stays silent, with no error. */
const FIRST_SOUND_MS = 2_000

export interface AudioSource {
  close(): void
}

interface AudioSourceEvents {
  /** Sound, in order, as 16 kHz mono PCM16. */
  onSound(samples: Int16Array): void
  /** The sound stopped by itself: its device went away, or its permission did. */
  onEnded(): void
}

/** Chromium's reader of a track's raw frames, which TypeScript's DOM types lack. */
declare const MediaStreamTrackProcessor: new (init: {
  track: MediaStreamTrack
}) => { readable: ReadableStream<{ close(): void }> }

/** The sound of everyone else in the call: whatever this Mac plays, with no picture. */
function openCallAudio(): Promise<MediaStream> {
  return navigator.mediaDevices.getDisplayMedia({
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false },
    video: false,
  })
}

/** The microphone, without what this Mac is playing. */
function openMicrophone(): Promise<MediaStream> {
  const audio: MediaTrackConstraints & { echoCancellation: unknown } = {
    channelCount: 1,
    echoCancellation: 'all',
    noiseSuppression: true,
    autoGainControl: true,
  }
  return navigator.mediaDevices.getUserMedia({ audio })
}

/** Fails unless the track really delivers sound. An AudioContext would play zeros for it. */
async function expectSound(track: MediaStreamTrack): Promise<void> {
  const probe = track.clone()
  const reader = new MediaStreamTrackProcessor({ track: probe }).readable.getReader()
  let timer: ReturnType<typeof setTimeout> | undefined
  const silence = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), FIRST_SOUND_MS)
  })
  try {
    const first = await Promise.race([reader.read(), silence])
    first?.value?.close()
    if (!first || first.done) throw new Error('The track delivers no sound')
  } finally {
    clearTimeout(timer)
    void reader.cancel().catch(() => {})
    probe.stop()
  }
}

/**
 * Opens a track's sound. This is all that knows how sound is captured: another way of hearing the
 * call replaces {@link openCallAudio}. The call's sound needs a user gesture to open.
 */
export async function openAudioSource(
  track: DesktopMeetingTrack,
  { onSound, onEnded }: AudioSourceEvents
): Promise<AudioSource> {
  const stream = await (track === 'me' ? openMicrophone() : openCallAudio())
  const [audio] = stream.getAudioTracks()
  // No speakers: this only listens, and must not follow the Mac from one output to the next.
  const options: AudioContextOptions & { sinkId: { type: 'none' } } = {
    sampleRate: MEETING_SAMPLE_RATE,
    sinkId: { type: 'none' },
  }
  const context = new AudioContext(options)
  const close = () => {
    for (const each of stream.getTracks()) each.stop()
    if (context.state !== 'closed') void context.close()
  }
  try {
    if (!audio) throw new Error('The request was granted without sound')
    await expectSound(audio)
    await context.audioWorklet.addModule('./recorder-worklet.js')
    const worklet = new AudioWorkletNode(context, 'pcm', { numberOfOutputs: 0 })
    worklet.port.onmessage = ({ data }: MessageEvent<Int16Array>) => onSound(data)
    context.createMediaStreamSource(stream).connect(worklet)
    await context.resume()
    audio.onended = () => {
      close()
      onEnded()
    }
    return { close }
  } catch (error) {
    close()
    throw error
  }
}
