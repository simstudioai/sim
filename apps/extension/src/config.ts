declare const __SIM_ORIGIN__: string
export const SIM_ORIGIN = __SIM_ORIGIN__
export const PAGE_ACCESS_ORIGINS = ['https://*/*', 'http://*/*']
export const REFERENCE_PAGE_KEY = 'referenceCurrentPage'
export const OPEN_SIM_COMMAND = 'open-sim'
export const VISIT_SHORT_HOSTS_MESSAGE = 'visit-short-hosts'
export const CAPTURE_INTENT_KEY = 'captureIntent'
export const CAPTURE_INTENT_TTL_MS = 30_000
export const captureIntentKey = (windowId: number, intentId: string) =>
  `${CAPTURE_INTENT_KEY}:${windowId}:${intentId}`
/** Where Google Meet calls run; access to it is all that naming their speakers needs. */
export const MEET_ORIGIN = 'https://meet.google.com'
export const MEET_ORIGINS = [`${MEET_ORIGIN}/*`]
/** Whether the person turned on naming Meet speakers; it runs only while Meet access is granted too. */
export const MEET_SPEAKERS_KEY = 'nameMeetSpeakers'
export const MEET_SPEAKER_TURNS_MESSAGE = 'meet-speaker-turns'
export const MEET_SPEAKERS_STOP_MESSAGE = 'meet-speakers-stop'
