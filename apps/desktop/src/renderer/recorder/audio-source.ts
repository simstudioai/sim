import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { MEETING_SAMPLE_RATE } from '@/shared/meeting-capture'

/** How long the audio thread is given to hand on what it holds. */
const FLUSH_MS = 200
/** A track macOS will not let Sim hear opens as usual and then stays silent, with no error. */
const FIRST_SOUND_MS = 2_000

export interface AudioSource {
  /** Stops it, once the last of its sound has been handed on. */
  close(): Promise<void>
  /** The device it hears. */
  device: Pick<MediaTrackSettings, 'deviceId' | 'groupId'>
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

/**
 * The microphone, without what this Mac is playing. With no device named, macOS's default input
 * as it is now: the stream stays on that device when the default changes later.
 */
function openMicrophone(deviceId: string | null): Promise<MediaStream> {
  const audio: MediaTrackConstraints & { echoCancellation: unknown } = {
    ...(deviceId && { deviceId: { exact: deviceId } }),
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
 * call replaces {@link openCallAudio}. The call's sound needs a user gesture to open. `microphone`
 * names the device the person's own sound is heard through; null is this Mac's default.
 */
export async function openAudioSource(
  track: DesktopMeetingTrack,
  { onSound, onEnded }: AudioSourceEvents,
  microphone: string | null
): Promise<AudioSource> {
  const stream = await (track === 'me' ? openMicrophone(microphone) : openCallAudio())
  const [audio] = stream.getAudioTracks()
  // No speakers: this only listens, and must not follow the Mac from one output to the next.
  const options: AudioContextOptions & { sinkId: { type: 'none' } } = {
    sampleRate: MEETING_SAMPLE_RATE,
    sinkId: { type: 'none' },
  }
  let context: AudioContext
  try {
    context = new AudioContext(options)
  } catch (error) {
    for (const each of stream.getTracks()) each.stop()
    throw error
  }
  let worklet: AudioWorkletNode | null = null
  let flushed = () => {}
  const close = async () => {
    const port = worklet?.port
    worklet = null
    try {
      if (port) {
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, FLUSH_MS)
          flushed = () => {
            clearTimeout(timer)
            resolve()
          }
          port.postMessage('flush')
        })
      }
    } finally {
      // The device is let go of even when handing on the last sound fails.
      for (const each of stream.getTracks()) each.stop()
      if (context.state !== 'closed') void context.close()
    }
  }
  try {
    if (!audio) throw new Error('The request was granted without sound')
    await expectSound(audio)
    await context.audioWorklet.addModule('./recorder-worklet.js')
    worklet = new AudioWorkletNode(context, 'pcm', { numberOfOutputs: 0 })
    worklet.port.onmessage = ({ data }: MessageEvent<Int16Array | 'flushed'>) => {
      if (data === 'flushed') flushed()
      else onSound(data)
    }
    context.createMediaStreamSource(stream).connect(worklet)
    await context.resume()
    audio.onended = () => void close().then(onEnded)
    const { deviceId, groupId } = audio.getSettings()
    return { close, device: { deviceId, groupId } }
  } catch (error) {
    void close()
    throw error
  }
}
