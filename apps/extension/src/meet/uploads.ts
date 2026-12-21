import {
  MEET_SPEAKER_TURNS_MAX,
  MEET_SPEAKERS_PATH,
  meetSpeakersAnswerSchema,
  type MeetSpeakerTurn,
  meetSpeakerTurnSchema,
} from '@sim/browser-extension-protocol'
import { createLogger } from '@sim/logger'
import { z } from 'zod'
import {
  MEET_ORIGIN,
  MEET_ORIGINS,
  MEET_SPEAKER_TURNS_MESSAGE,
  MEET_SPEAKERS_KEY,
  SIM_ORIGIN,
} from '@/config'

const logger = createLogger('MeetSpeakers')
const SCRIPT_ID = 'meet-speakers'
/** Turns wait this long to go together, so a call sends one request every few seconds at most. */
const BATCH_MS = 5_000
/** Once Sim says nothing is recording, it is asked again no sooner than this, and sent no names. */
const ASK_AGAIN_MS = 60_000

const turnsMessageSchema = z.object({
  type: z.literal(MEET_SPEAKER_TURNS_MESSAGE),
  turns: z.array(meetSpeakerTurnSchema).max(MEET_SPEAKER_TURNS_MAX),
})

let enabled = false
/**
 * Whether Sim last said this person is recording, and so takes their turns. Until it has said so,
 * it is asked first, so that no name leaves before a recording is known to want it.
 */
let recording = false
let askAgainAt = 0
let pending: MeetSpeakerTurn[] = []
let timer: ReturnType<typeof setTimeout> | null = null

/** Sends what Meet showed, or while nothing records, asks only whether something does now. */
async function upload() {
  if (!enabled) return
  const turns = recording ? pending.splice(0) : []
  let answered = false
  try {
    const response = await fetch(`${SIM_ORIGIN}${MEET_SPEAKERS_PATH}`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ sentAt: Date.now(), turns }),
    })
    // Refused, as when signed out, is final; a busy or failing Sim may pass, so the turns wait.
    answered = response.status < 500 && response.status !== 429
    recording =
      response.ok && meetSpeakersAnswerSchema.parse(await response.json()).recording === true
  } catch {
    logger.warn('Could not send who Meet showed speaking')
    recording = false
  }
  // Sim drops what came before the recording started, so turns kept for later can only be late.
  if (!answered) pending = [...turns, ...pending].slice(-MEET_SPEAKER_TURNS_MAX)
  if (!recording) askAgainAt = Date.now() + ASK_AGAIN_MS
}

function schedule() {
  if (timer || pending.length === 0) return
  const delayMs = recording ? BATCH_MS : Math.max(askAgainAt - Date.now(), 0)
  timer = setTimeout(() => {
    void upload().finally(() => {
      timer = null
      schedule()
    })
  }, delayMs)
}

/**
 * Reads Meet calls only while the person has turned it on and Chrome grants access to Meet, and
 * stops reading as soon as either is taken back.
 */
async function sync() {
  const [stored, allowed, registered] = await Promise.all([
    chrome.storage.local.get(MEET_SPEAKERS_KEY),
    chrome.permissions.contains({ origins: MEET_ORIGINS }),
    chrome.scripting.getRegisteredContentScripts({ ids: [SCRIPT_ID] }),
  ])
  enabled = stored[MEET_SPEAKERS_KEY] === true && allowed
  if (!enabled) pending = []
  if (enabled && registered.length === 0) {
    await chrome.scripting.registerContentScripts([
      { id: SCRIPT_ID, matches: MEET_ORIGINS, js: ['meet-speakers.js'], runAt: 'document_idle' },
    ])
  } else if (!enabled && registered.length > 0) {
    await chrome.scripting.unregisterContentScripts({ ids: [SCRIPT_ID] })
  }
}

/**
 * Names Meet speakers in Sim meeting notes, once the person turns it on: the Meet page hands over
 * who it shows speaking, and this sends those names and times to Sim while Sim says the person is
 * recording, in batches, keeping nothing but the batch.
 */
export function registerMeetSpeakers() {
  let syncing = Promise.resolve()
  const resync = () => {
    syncing = syncing
      .then(sync)
      .catch(() => logger.warn('Could not turn naming Meet speakers on or off'))
  }
  resync()
  chrome.runtime.onInstalled.addListener(resync)
  chrome.permissions.onAdded.addListener(resync)
  chrome.permissions.onRemoved.addListener(resync)
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && MEET_SPEAKERS_KEY in changes) resync()
  })
  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    if (sender.id !== chrome.runtime.id || sender.frameId !== 0) return
    if (!sender.url || new URL(sender.url).origin !== MEET_ORIGIN) return
    const parsed = turnsMessageSchema.safeParse(message)
    if (!parsed.success) return
    // A message can be what wakes this worker, before it has read whether naming is on.
    void syncing.then(() => {
      if (!enabled) return
      pending = [...pending, ...parsed.data.turns].slice(-MEET_SPEAKER_TURNS_MAX)
      schedule()
    })
  })
}
