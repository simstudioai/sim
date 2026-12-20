/** The hidden page that hears a meeting. The main process drives it through `meetingCapture`. */
import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { CaptureTrack } from '@/renderer/recorder/capture-track'
import type { SpeechTrack } from '@/renderer/recorder/speech-track'
import {
  type CaptureCommand,
  type CapturePageApi,
  MEETING_TRACKS,
  PAUSE_LINGER_MS,
} from '@/shared/meeting-capture'
import { MeetingClock } from '@/shared/meeting-clock'

declare global {
  interface Window {
    simRecorder: CapturePageApi
    meetingCapture(command: CaptureCommand): Promise<void> | undefined
  }
}

/** How long the devices are left to settle: plugging one in tells of several changes in a row. */
const DEVICES_SETTLE_MS = 500

const api = window.simRecorder
/** The microphone chosen to hear the person through; null is this Mac's default. */
let microphone: string | null = null
let settling: number | undefined
let tracks = new Map<DesktopMeetingTrack, CaptureTrack>()
/** What was transcribing the tracks of a meeting just paused, in case it goes straight on. */
const paused = new Map<DesktopMeetingTrack, { speech: SpeechTrack; timer: number }>()
/** The meeting's key terms as Sim last gave them; null until it has. */
let keyterms: readonly string[] | null = null

function takePaused(name: DesktopMeetingTrack): SpeechTrack | null {
  const entry = paused.get(name)
  if (!entry) return null
  clearTimeout(entry.timer)
  paused.delete(name)
  return entry.speech
}

/** The releases still under way, which a final one waits for: they may yet leave a pause's sessions. */
let releasing: Promise<unknown> = Promise.resolve()
/** Until the tracks let go of last have handed on their sessions, which a start may go on with. */
let handingOver: Promise<unknown> = Promise.resolve()
/** Goes up with each start and halt; what was asked for last is what holds. */
let turn = 0

/** Hears the meeting, with the sessions of a pause it goes on from, once that pause has left them. */
async function start(elapsedMs: number, chosen: string | null): Promise<void> {
  const mine = ++turn
  microphone = chosen
  const clock = new MeetingClock(elapsedMs)
  for (const track of tracks.values()) void track.release().then((speech) => speech?.finish())
  tracks = new Map()
  await handingOver
  if (turn !== mine) return
  tracks = new Map(
    MEETING_TRACKS.map((name) => [
      name,
      new CaptureTrack(
        name,
        clock,
        api,
        takePaused(name),
        name === 'me' ? microphone : null,
        () => keyterms
      ),
    ])
  )
  for (const track of tracks.values()) void track.open()
}

/** Stops hearing at once. What was heard last still goes out, and it is over once it has. */
async function release(pausing: boolean): Promise<void> {
  const released = [...tracks]
  tracks = new Map()
  const earlier = releasing
  const speeches = Promise.all(
    released.map(async ([name, track]) => ({ name, speech: await track.release() }))
  )
  const handedOver = speeches.then((all) => {
    if (!pausing) return
    for (const { name, speech } of all) {
      if (!speech) continue
      const timer = window.setTimeout(() => void takePaused(name)?.finish(), PAUSE_LINGER_MS)
      paused.set(name, { speech, timer })
    }
  })
  handingOver = Promise.all([handingOver, handedOver])
  const releases = speeches.then((all) =>
    Promise.all(all.map(({ speech }) => (pausing ? speech?.flush() : speech?.finish())))
  )
  releasing = Promise.all([earlier, releases])
  await releases
  if (pausing) return
  await earlier
  await Promise.all(MEETING_TRACKS.map((name) => takePaused(name)?.finish()))
}

/** Tells Sim which microphones there are, and has the person heard through the one they should. */
async function devicesChanged(): Promise<void> {
  // Nothing to go on: the next change of devices tries again.
  const devices = await navigator.mediaDevices.enumerateDevices().catch(() => null)
  if (!devices) return
  const inputs = devices.filter(({ kind }) => kind === 'audioinput')
  const microphones = inputs
    .filter(({ deviceId, label }) => label && deviceId !== 'default')
    .map(({ deviceId, label }) => ({ deviceId, label }))
  api.send({ type: 'microphones', microphones })
  tracks.get('me')?.devicesChanged(inputs)
}

navigator.mediaDevices.addEventListener('devicechange', () => {
  clearTimeout(settling)
  settling = window.setTimeout(() => void devicesChanged(), DEVICES_SETTLE_MS)
})
void devicesChanged()

window.meetingCapture = (command): Promise<void> | undefined => {
  switch (command.type) {
    case 'start':
      void start(command.elapsedMs, command.microphone)
      break
    case 'microphone':
      microphone = command.microphone
      tracks.get('me')?.switchMicrophone(microphone)
      break
    case 'retry':
      void tracks.get(command.track)?.open()
      break
    case 'keyterms':
      keyterms = command.keyterms
      for (const track of tracks.values()) track.applyKeyterms()
      for (const { speech } of paused.values()) speech.applyKeyterms()
      break
    case 'flush':
      return Promise.all([...tracks.values()].map((track) => track.flush())).then(() => undefined)
    case 'halt':
      turn += 1
      // The page outlives the meeting; the next one must not hear this one's names.
      if (!command.pausing) keyterms = null
      void release(command.pausing).then(() => api.send({ type: 'halted', id: command.id }))
      break
  }
}
