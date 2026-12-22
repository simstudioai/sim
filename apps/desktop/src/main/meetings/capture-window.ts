import { join } from 'node:path'
import type { DesktopMeetingTrack } from '@sim/desktop-bridge'
import { createLogger } from '@sim/logger'
import { isSpeechProviderUrl, type SpeechSession } from '@sim/speech-protocol'
import { getErrorMessage } from '@sim/utils/errors'
import { isRecordLike } from '@sim/utils/object'
import type { Session, WebFrameMain } from 'electron'
import { app, BrowserWindow, session } from 'electron'
import { attachLocalPageProtocol, LOCAL_PAGE_ORIGIN, localPageUrl } from '@/main/local-pages'
import type { MeetingCapture } from '@/main/meetings/recorder'
import { isShellWindowSender } from '@/main/shell-window'
import { ensureMicrophoneAccess } from '@/main/window'
import { createSecureWebPreferences } from '@/main/window-preferences'
import {
  type CaptureCommand,
  type CaptureEvent,
  MEETING_TRACKS,
  type Microphone,
  type NoSpeechSession,
  PAUSE_LINGER_MS,
} from '@/shared/meeting-capture'

const logger = createLogger('MeetingCapture')

/** Never saved to disk, and shared with no other window. */
const PARTITION = 'meeting-recorder'
/**
 * Every speech-to-text provider's hosts, coarser than the allowlist that cancels anything else:
 * a filter pattern cannot name Transcribe's Regions one by one.
 */
const SPEECH_HOSTS = {
  urls: ['wss://*.elevenlabs.io/*', 'wss://api.openai.com/*', 'wss://*.amazonaws.com/*'],
}
const PAGE_URL = localPageUrl('recorder.html')
/** Longer than the page itself waits for the last words. */
const HALT_TIMEOUT_MS = 4_000
/** How long the page of a paused meeting is kept past the sessions it holds. */
const LINGER_MS = PAUSE_LINGER_MS + HALT_TIMEOUT_MS

interface CaptureWindowDeps {
  onEvent(event: CaptureEvent): void
  onCrash(): void
  openSpeechSession(track: DesktopMeetingTrack): Promise<SpeechSession | NoSpeechSession>
  /** The microphone chosen to hear the person through; null is this Mac's default. */
  microphone(): string | null
  /** The microphones this Mac has, as the page last saw them. */
  onMicrophones(microphones: Microphone[]): void
}

/**
 * Connects to speech-to-text as the app it is, with no Origin, as native clients do. Chromium
 * would name the bundled page as the web origin, which is no web site and which a provider may
 * refuse. No provider needs one: each takes its credential in the URL or the handshake.
 */
function asNativeClient(headers: Record<string, string>): Record<string, string> {
  return Object.fromEntries(
    Object.entries(headers).filter(([name]) => name.toLowerCase() !== 'origin')
  )
}

/** How the page is told something. */
function script(message: CaptureCommand): string {
  return `meetingCapture(${JSON.stringify(message)})`
}

/** The one document that may hear anything. */
function isRecorderFrame(frame: WebFrameMain | null | undefined): boolean {
  return frame?.url === PAGE_URL && frame.parent === null
}

/**
 * The recorder's own permissions: its page may hear the microphone and the sound of this Mac, and
 * reach the speech-to-text provider. Every other window keeps its own session and rules.
 */
function configureSession(ses: Session): void {
  attachLocalPageProtocol(ses)
  ses.webRequest.onBeforeRequest(({ url }, callback) => {
    const isPage = url.startsWith(`${LOCAL_PAGE_ORIGIN}/`)
    callback({ cancel: !isPage && !isSpeechProviderUrl(url) })
  })
  ses.webRequest.onBeforeSendHeaders(SPEECH_HOSTS, ({ requestHeaders }, callback) => {
    callback({ requestHeaders: asNativeClient(requestHeaders) })
  })
  ses.setPermissionRequestHandler((contents, permission, callback, details) => {
    // Electron asks for the Mac's sound as `media` of no type, and from Electron 45 as `display-capture`.
    const mediaTypes = ('mediaTypes' in details && details.mediaTypes) || []
    const isSound =
      permission === 'display-capture' ||
      (permission === 'media' && mediaTypes.every((type) => type === 'audio'))
    if (!isSound || contents.getURL() !== PAGE_URL) callback(false)
    else if (mediaTypes.length > 0) void ensureMicrophoneAccess().then(callback)
    else callback(true)
  })
  ses.setPermissionCheckHandler(
    (contents, permission: string, _origin, details) =>
      contents?.getURL() === PAGE_URL &&
      (permission === 'media' ? details.mediaType !== 'video' : permission === 'display-capture')
  )
  ses.setDisplayMediaRequestHandler((request, callback) => {
    const allowed = isRecorderFrame(request.frame) && !request.videoRequested
    callback(allowed ? { audio: 'loopback' } : {})
  })
}

function isTrack(value: unknown): value is DesktopMeetingTrack {
  return MEETING_TRACKS.some((track) => track === value)
}

/** Hears the meeting in a hidden window, opened when first needed. */
export function createMeetingCapture(deps: CaptureWindowDeps): MeetingCapture {
  let win: BrowserWindow | null = null
  let loaded: Promise<void> = Promise.resolve()
  let hearing = false
  /** Goes up with each start and halt, the last of which says what becomes of the page. */
  let turn = 0
  /** The halts still being heard out, by their turn. */
  const halting = new Map<number, () => void>()
  let lingering: NodeJS.Timeout | null = null

  function destroy(): void {
    const old = win
    win = null
    hearing = false
    for (const settle of halting.values()) settle()
    if (old && !old.isDestroyed()) old.destroy()
  }

  function receive(event: CaptureEvent): void {
    if (event.type === 'halted') {
      halting.get(event.id)?.()
    } else if (event.type === 'lost') {
      const { track, retryInMs } = event
      setTimeout(() => {
        if (hearing) command({ type: 'retry', track })
      }, retryInMs)
    } else if (event.type === 'microphones') {
      deps.onMicrophones(event.microphones)
    } else {
      deps.onEvent(event)
    }
  }

  function open(): BrowserWindow {
    const ses = session.fromPartition(PARTITION)
    configureSession(ses)
    const opened = new BrowserWindow({
      show: false,
      webPreferences: {
        ...createSecureWebPreferences(
          PARTITION,
          join(__dirname, 'recorder-preload.cjs'),
          app.isPackaged
        ),
        // Hidden, and busy all the same.
        backgroundThrottling: false,
      },
    })
    const { webContents } = opened
    webContents.on('will-navigate', (event) => event.preventDefault())
    webContents.on('render-process-gone', (_event, { reason }) => {
      if (win !== opened) return
      logger.error('The meeting recorder crashed', { reason })
      const wasHearing = hearing
      destroy()
      if (wasHearing) deps.onCrash()
    })
    webContents.ipc.on('recorder:event', (event, message: unknown) => {
      if (win !== opened || !isShellWindowSender(opened, PAGE_URL, event)) return
      if (isRecordLike(message) && typeof message.type === 'string') {
        receive(message as CaptureEvent)
      }
    })
    webContents.ipc.handle('recorder:speech-session', (event, track: unknown) => {
      const mine = win === opened && isShellWindowSender(opened, PAGE_URL, event)
      if (!mine || !isTrack(track)) throw new Error('Untrusted recorder sender')
      return deps.openSpeechSession(track)
    })
    loaded = opened.loadURL(PAGE_URL)
    return opened
  }

  async function halt(pausing: boolean): Promise<void> {
    if (!win) return
    hearing = false
    turn += 1
    const id = turn
    if (lingering) clearTimeout(lingering)
    await new Promise<void>((resolve) => {
      halting.set(id, resolve)
      setTimeout(resolve, HALT_TIMEOUT_MS)
      command({ type: 'halt', id, pausing })
    })
    halting.delete(id)
    // Resumed, or stopped again, meanwhile.
    if (turn !== id) return
    if (pausing) lingering = setTimeout(destroy, LINGER_MS)
    else destroy()
  }

  /** Runs as a user gesture, without which Chromium refuses the sound of this Mac. */
  function command(message: CaptureCommand): void {
    const target = win
    if (!target) return
    loaded
      .then(async () => {
        if (win === target) await target.webContents.executeJavaScript(script(message), true)
      })
      .catch((error: unknown) => {
        if (win !== target) return
        logger.error('The meeting recorder did not answer', { error: getErrorMessage(error) })
        destroy()
        if (message.type !== 'halt') deps.onCrash()
      })
  }

  return {
    start(elapsedMs, keepAudio) {
      if (lingering) clearTimeout(lingering)
      win ??= open()
      hearing = true
      turn += 1
      command({ type: 'start', elapsedMs, microphone: deps.microphone(), keepAudio })
    },
    switchMicrophone(microphone) {
      command({ type: 'microphone', microphone })
    },
    retry(track) {
      command({ type: 'retry', track })
    },
    updateKeyterms(keyterms) {
      command({ type: 'keyterms', keyterms: [...keyterms] })
    },
    async flush() {
      const target = win
      if (!target || !hearing) return
      await target.webContents
        .executeJavaScript(script({ type: 'flush' }), true)
        // Best effort: what is being said arrives by itself soon enough.
        .catch(() => {})
    },
    pause: () => halt(true),
    halt: () => halt(false),
    abort: destroy,
  }
}
