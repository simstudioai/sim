import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => import('@/test/electron-mock'))
const microphone = vi.hoisted(() => ({ allowed: true }))
vi.mock('@/main/window', () => ({ ensureMicrophoneAccess: async () => microphone.allowed }))

import { session } from 'electron'
import { createMeetingCapture } from '@/main/meetings/capture-window'
import { BrowserWindow } from '@/test/electron-mock'

type Handler = (...args: never[]) => unknown

/** What the recorder's session was told to do with requests and permissions. */
let handlers: Record<string, Handler>
let headerFilter: unknown
let heard: unknown[]
let asked: string[]
let page: BrowserWindow

const PAGE_URL = 'sim-shell://pages/recorder.html'

/** Calls a handler that answers through a callback, and gives that answer. */
function answer(name: string, ...args: unknown[]): Promise<unknown> {
  return new Promise((resolve) => {
    const handler = handlers[name] as (...given: unknown[]) => void
    handler(...args, resolve)
  })
}

function contents(url: string) {
  return { getURL: () => url }
}

function ipc(kind: 'on' | 'handle', channel: string): Handler {
  const call = page.webContents.ipc[kind].mock.calls.find(([name]) => name === channel)
  if (!call) throw new Error(`Nothing listens on ${channel}`)
  return call[1] as Handler
}

/** An IPC event as Electron gives it, from the recorder page or from some other document. */
function from(sender: 'page' | 'subframe' | 'elsewhere') {
  const frame =
    sender === 'page'
      ? page.webContents.mainFrame
      : { url: PAGE_URL, parent: page.webContents.mainFrame }
  return {
    sender: sender === 'elsewhere' ? {} : page.webContents,
    senderFrame: sender === 'elsewhere' ? { url: 'https://sim.ai/' } : frame,
  }
}

beforeEach(() => {
  BrowserWindow.instances.length = 0
  handlers = {}
  heard = []
  asked = []
  microphone.allowed = true
  const keep = (name: string) => (handler: Handler) => {
    handlers[name] = handler
  }
  vi.mocked(session.fromPartition).mockReturnValue({
    protocol: { isProtocolHandled: () => false, handle: vi.fn() },
    webRequest: {
      onBeforeRequest: keep('request'),
      onBeforeSendHeaders: (filter: unknown, handler: Handler) => {
        headerFilter = filter
        handlers.headers = handler
      },
    },
    setPermissionRequestHandler: keep('permission'),
    setPermissionCheckHandler: keep('check'),
    setDisplayMediaRequestHandler: keep('displayMedia'),
  } as never)
  createMeetingCapture({
    onEvent: (event) => void heard.push(event),
    onCrash: () => {},
    openSpeechSession: async (track) => {
      asked.push(track)
      return { retryAfterMs: null }
    },
    microphone: () => null,
    onMicrophones: () => {},
  }).start(0, false)
  const [win] = BrowserWindow.instances
  page = win
  page.webContents.mainFrame = { url: PAGE_URL } as typeof page.webContents.mainFrame
})

describe('the recorder session', () => {
  it.each([
    [`${PAGE_URL}`, false],
    ['sim-shell://pages/recorder-worklet.js', false],
    ['wss://api.elevenlabs.io/v1/speech-to-text/realtime?token=t', false],
    ['https://api.elevenlabs.io/v1/speech-to-text', true],
    ['ws://api.elevenlabs.io/', true],
    ['wss://evil-elevenlabs.io/', true],
    ['wss://api.elevenlabs.io.evil.example/', true],
    ['wss://api.openai.com/v1/realtime?intent=transcription', false],
    ['https://api.openai.com/v1/realtime/client_secrets', true],
    [
      'wss://transcribestreaming.us-gov-west-1.amazonaws.com:8443/stream-transcription-websocket',
      false,
    ],
    ['wss://s3.us-east-1.amazonaws.com:8443/', true],
    ['https://sim.ai/api/organizations', true],
  ])('reaches %s only where allowed (cancelled: %s)', async (url, cancel) => {
    expect(await answer('request', { url })).toEqual({ cancel })
  })

  it('connects to speech-to-text as the app, with no web origin', async () => {
    expect(headerFilter).toEqual({
      urls: ['wss://*.elevenlabs.io/*', 'wss://api.openai.com/*', 'wss://*.amazonaws.com/*'],
    })
    const requestHeaders = { Origin: 'sim-shell://pages', origin: 'x', 'User-Agent': 'Sim' }
    expect(await answer('headers', { requestHeaders })).toEqual({
      requestHeaders: { 'User-Agent': 'Sim' },
    })
  })

  it.each([
    ['the microphone', PAGE_URL, 'media', ['audio'], true],
    ['the microphone, once macOS refuses it', PAGE_URL, 'media', ['audio'], false],
    ["this Mac's sound", PAGE_URL, 'display-capture', undefined, true],
    ["this Mac's sound, as Electron asks for it now", PAGE_URL, 'media', [], true],
    ['the camera', PAGE_URL, 'media', ['video'], false],
    ['the microphone and the camera', PAGE_URL, 'media', ['audio', 'video'], false],
    ['notifications', PAGE_URL, 'notifications', undefined, false],
    ['the microphone, for another page', 'https://sim.ai/', 'media', ['audio'], false],
  ])('grants %s only to the recorder page', async (what, url, permission, mediaTypes, granted) => {
    microphone.allowed = !what.includes('refuses')
    const details = mediaTypes ? { mediaTypes } : {}
    const granting = new Promise((resolve) => {
      const handler = handlers.permission as (...args: unknown[]) => void
      handler(contents(url), permission, resolve, details)
    })
    expect(await granting).toBe(granted)
  })

  it.each([
    [PAGE_URL, 'media', 'audio', true],
    [PAGE_URL, 'media', 'video', false],
    [PAGE_URL, 'display-capture', undefined, true],
    [PAGE_URL, 'geolocation', undefined, false],
    ['https://sim.ai/', 'media', 'audio', false],
  ])('says %s may check %s %s: %s', (url, permission, mediaType, allowed) => {
    const check = handlers.check as (...args: unknown[]) => boolean
    expect(check(contents(url), permission, '', { mediaType })).toBe(allowed)
  })

  it.each([
    ['the recorder page', 'page', false, { audio: 'loopback' }],
    ['the recorder page, wanting a picture', 'page', true, {}],
    ['a frame within it', 'subframe', false, {}],
  ] as const)(
    'shares the sound of this Mac with %s',
    async (_who, sender, videoRequested, given) => {
      const { senderFrame } = from(sender)
      const frame = { ...senderFrame, parent: sender === 'subframe' ? {} : null }
      expect(await answer('displayMedia', { frame, videoRequested })).toEqual(given)
    }
  )
})

describe('what the recorder page says', () => {
  it.each(['subframe', 'elsewhere'] as const)(
    'is heard only from the page itself, not %s',
    (sender) => {
      const event = { type: 'partial', track: 'me', text: 'hi' }
      ipc('on', 'recorder:event')(from(sender) as never, event as never)
      expect(heard).toEqual([])
      ipc('on', 'recorder:event')(from('page') as never, event as never)
      expect(heard).toEqual([event])
    }
  )

  it.each([
    ['subframe', 'me'],
    ['elsewhere', 'me'],
    ['page', 'everyone'],
  ] as const)('opens no speech session for %s asking for %s', async (sender, track) => {
    expect(() =>
      ipc('handle', 'recorder:speech-session')(from(sender) as never, track as never)
    ).toThrow()
    expect(asked).toEqual([])
    await ipc('handle', 'recorder:speech-session')(from('page') as never, 'others' as never)
    expect(asked).toEqual(['others'])
  })
})
