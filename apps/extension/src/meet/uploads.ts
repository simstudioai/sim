import {
  MEET_SPEAKER_TURNS_MAX,
  MEET_SPEAKERS_PATH,
  meetSpeakersAnswerSchema,
  meetSpeakerTurnSchema,
} from '@sim/browser-extension-protocol'
import { createLogger } from '@sim/logger'
import { z } from 'zod'
import {
  MEET_ORIGIN,
  MEET_ORIGINS,
  MEET_SPEAKER_TURNS_MESSAGE,
  MEET_SPEAKERS_KEY,
  MEET_SPEAKERS_STOP_MESSAGE,
  SIM_ORIGIN,
} from '@/config'

const logger = createLogger('MeetSpeakers')
const SCRIPT_ID = 'meet-speakers'
const SCRIPT_FILE = 'meet-speakers.js'
const STATE_KEY = 'meetSpeakers'
const ALARM = 'meet-speakers'
/** Turns wait this long to go together, so a call sends one request every few seconds at most. */
const BATCH_MS = 5_000
/** Once Sim says nothing is recording, it is asked again no sooner than this, and sent no names. */
const ASK_AGAIN_MS = 60_000
/** The soonest Chrome wakes a stopped worker by alarm. */
const ALARM_MIN_MS = 30_000
const SEND_TIMEOUT_MS = 15_000

const turnsMessageSchema = z.object({
  type: z.literal(MEET_SPEAKER_TURNS_MESSAGE),
  turns: z.array(meetSpeakerTurnSchema).max(MEET_SPEAKER_TURNS_MAX),
})

/**
 * What waits to be sent, kept in session storage, which Chrome holds in memory only, so a worker
 * stopped while idle picks it up again.
 */
const stateSchema = z.object({
  /** By the browser's clock. */
  pending: z.array(meetSpeakerTurnSchema),
  /**
   * Whether Sim last said this person records, and so takes their turns. Until it has said so it is
   * asked first, so that no name leaves before a recording is known to want it.
   */
  recording: z.boolean(),
  /** When Sim is next sent to, no matter what else comes to wait; null leaves it to the next turn. */
  dueAt: z.number().nullable(),
  /** How far Sim's clock runs ahead of the browser's. */
  offsetMs: z.number(),
  /**
   * Whether some of `pending` was sent and never answered. Sim may have kept it, and knows it again
   * only by the same times, so `offsetMs` stays as it was until it is answered.
   */
  unanswered: z.boolean(),
})
type UploadState = z.output<typeof stateSchema>
const FRESH: UploadState = {
  pending: [],
  recording: false,
  dueAt: null,
  offsetMs: 0,
  unanswered: false,
}

let enabled = false
let timer: ReturnType<typeof setTimeout> | null = null
/** Every change of state, one at a time, so a message never lands in the middle of a send. */
let queue = Promise.resolve()

function serially<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task)
  queue = run.then(
    () => undefined,
    () => logger.warn('Could not name Meet speakers')
  )
  return run
}

async function readState(): Promise<UploadState> {
  const stored = await chrome.storage.session.get(STATE_KEY)
  return stateSchema.safeParse(stored[STATE_KEY]).data ?? FRESH
}

/** Saves the state, and wakes the worker when it is next due, even if Chrome stops it meanwhile. */
async function saveState(state: UploadState) {
  await chrome.storage.session.set({ [STATE_KEY]: state })
  if (timer) clearTimeout(timer)
  timer = null
  if (!enabled || state.pending.length === 0 || state.dueAt === null) {
    await chrome.alarms.clear(ALARM)
    return
  }
  timer = setTimeout(() => void serially(upload), Math.max(state.dueAt - Date.now(), 0))
  await chrome.alarms.create(ALARM, { when: Math.max(state.dueAt, Date.now() + ALARM_MIN_MS) })
}

/** Sends what Meet showed, or while nothing records, asks only whether something does now. */
async function upload() {
  const state = await readState()
  // The timer and the alarm can both come for one send, and either a moment early.
  if (state.dueAt === null || state.dueAt > Date.now()) return saveState(state)
  if (!enabled || state.pending.length === 0) return
  const turns = state.recording
    ? state.pending.map(({ name, startAt, endAt }) => ({
        name,
        startAt: startAt + state.offsetMs,
        endAt: endAt + state.offsetMs,
      }))
    : []
  // Saved first, so that a worker stopped while sending sends the same again.
  if (turns.length > 0)
    await chrome.storage.session.set({ [STATE_KEY]: { ...state, unanswered: true } })
  let answered = false
  let recording = false
  let { offsetMs } = state
  try {
    const sentAt = Date.now()
    const response = await fetch(`${SIM_ORIGIN}${MEET_SPEAKERS_PATH}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ turns }),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
    })
    if (response.ok) {
      const answer = meetSpeakersAnswerSchema.parse(await response.json())
      recording = answer.recording
      offsetMs = Math.round(answer.now - (sentAt + Date.now()) / 2)
      answered = true
    } else {
      // Refused, as when signed out, is final; a busy or failing Sim may pass, so the turns wait.
      answered = response.status < 500 && response.status !== 429
    }
  } catch {
    logger.warn('Could not send who Meet showed speaking')
  }
  // Kept, or seen while nothing was recording: either way these are not to be sent again.
  const pending = answered && (turns.length > 0 || !recording) ? [] : state.pending
  const unanswered = pending.length > 0 && (state.unanswered || turns.length > 0)
  const nextAt = pending.length > 0 ? Date.now() : null
  // Turning it off waits for this, then lets go of everything, so nothing comes back after it.
  await saveState({
    pending,
    recording,
    dueAt: recording ? nextAt : Date.now() + ASK_AGAIN_MS,
    offsetMs: unanswered ? state.offsetMs : offsetMs,
    unanswered,
  })
}

async function queueTurns(turns: UploadState['pending']): Promise<boolean> {
  if (!enabled) return false
  const state = await readState()
  await saveState({
    ...state,
    pending: [...state.pending, ...turns].slice(-MEET_SPEAKER_TURNS_MAX),
    dueAt: state.dueAt ?? Date.now() + BATCH_MS,
  })
  return true
}

/** The Meet tabs open now; Chrome lists them only while access to Meet is granted. */
const meetTabIds = async () =>
  (await chrome.tabs.query({ url: MEET_ORIGINS })).flatMap(({ id }) =>
    id === undefined ? [] : [id]
  )

/**
 * Reads Meet calls only while the person has turned it on and Chrome grants access to Meet. When
 * that changes, it starts reading the calls open now, or stops every copy already reading, and lets
 * go of what waits to be sent, so that turning it on again asks Sim before sending a name. Chrome
 * keeps the registered script while this worker is stopped, so it tells which of the two was last
 * done; it changes last, so that a worker stopped halfway does it all again. An update leaves the
 * copies already reading behind, so it takes a `restart` whether or not anything changed.
 */
async function sync(restart: boolean) {
  const [stored, allowed, registered] = await Promise.all([
    chrome.storage.local.get(MEET_SPEAKERS_KEY),
    chrome.permissions.contains({ origins: MEET_ORIGINS }),
    chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] }),
  ])
  enabled = stored[MEET_SPEAKERS_KEY] === true && allowed
  const wasEnabled = registered.length > 0
  if (enabled === wasEnabled && !(enabled && restart)) {
    // A worker that was stopped with turns waiting picks them up here.
    await saveState(await readState())
    return
  }
  await saveState(FRESH)
  if (enabled) {
    for (const tabId of await meetTabIds()) {
      void chrome.scripting
        .executeScript({ target: { tabId }, files: [SCRIPT_FILE] })
        .catch(() => undefined)
    }
    if (!wasEnabled) {
      await chrome.scripting.registerContentScripts([
        { id: SCRIPT_ID, matches: MEET_ORIGINS, js: [SCRIPT_FILE], runAt: 'document_idle' },
      ])
    }
  } else {
    // Without access, Chrome no longer says which tabs are Meet, so every tab is told.
    for (const { id } of await chrome.tabs.query({})) {
      if (id !== undefined)
        void chrome.tabs.sendMessage(id, MEET_SPEAKERS_STOP_MESSAGE).catch(() => undefined)
    }
    await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] })
  }
}

/**
 * Names Meet speakers in Sim meeting notes, once the person turns it on: the Meet page hands over
 * who it shows speaking, and this sends those names and times to Sim while Sim says the person is
 * recording, in batches, keeping nothing but the batch.
 */
export function registerMeetSpeakers() {
  const resync = (restart = false) => void serially(() => sync(restart))
  resync()
  chrome.runtime.onInstalled.addListener(() => resync(true))
  chrome.permissions.onAdded.addListener(() => resync())
  chrome.permissions.onRemoved.addListener(() => resync())
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && MEET_SPEAKERS_KEY in changes) resync()
  })
  chrome.alarms.onAlarm.addListener(({ name }) => {
    if (name === ALARM) void serially(upload)
  })
  chrome.runtime.onMessage.addListener((message: unknown, sender, sendResponse) => {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0) return
    if (!sender.url || new URL(sender.url).origin !== MEET_ORIGIN) return
    const parsed = turnsMessageSchema.safeParse(message)
    if (!parsed.success) return
    // Answers whether naming is still on, so a copy reading a page it was turned off for stops.
    void serially(() => queueTurns(parsed.data.turns)).then(sendResponse, () => sendResponse(true))
    return true
  })
}
