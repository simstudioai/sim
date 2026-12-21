import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { CaptureCommand } from '@/shared/meeting-capture'

interface Page {
  destroyed: boolean
  commands: CaptureCommand[]
  say(event: unknown): void
}

/** The hidden pages opened, each hearing commands and answering only as a test has it. */
const opened = vi.hoisted(() => ({ pages: [] as Page[] }))
vi.mock('electron', async () => ({
  ...(await import('@/test/electron-mock')),
  session: {
    fromPartition: () => ({
      webRequest: { onBeforeRequest() {}, onBeforeSendHeaders() {} },
      setPermissionRequestHandler() {},
      setPermissionCheckHandler() {},
      setDisplayMediaRequestHandler() {},
    }),
  },
  BrowserWindow: class {
    readonly page: Page = { destroyed: false, commands: [], say: () => {} }
    readonly webContents = {
      on() {},
      ipc: {
        handle() {},
        on: (_channel: string, listener: (event: unknown, message: unknown) => void) => {
          this.page.say = (message) => listener({}, message)
        },
      },
      executeJavaScript: async (script: string) => {
        this.page.commands.push(JSON.parse(script.slice('meetingCapture('.length, -1)))
      },
    }
    constructor() {
      opened.pages.push(this.page)
    }
    async loadURL() {}
    isDestroyed = () => this.page.destroyed
    destroy() {
      this.page.destroyed = true
    }
  },
}))
vi.mock('@/main/local-pages', () => ({
  attachLocalPageProtocol: () => {},
  LOCAL_PAGE_ORIGIN: 'sim-shell://pages',
  localPageUrl: (name: string) => `sim-shell://pages/${name}`,
}))
vi.mock('@/main/shell-window', () => ({ isShellWindowSender: () => true }))

import { createMeetingCapture } from '@/main/meetings/capture-window'

const SECOND = 1_000

let capture: ReturnType<typeof createMeetingCapture>
let chosen: string | null
let microphones: unknown[]
let heard: unknown[]

const advance = (ms: number) => vi.advanceTimersByTimeAsync(ms)
/** The page has heard out the nth time it was told to stop. */
function heardOut(nth: number): void {
  const [page] = opened.pages
  const halts = page.commands.filter((command) => command.type === 'halt')
  page.say({ ...halts[nth], type: 'halted' })
}

beforeEach(() => {
  vi.useFakeTimers()
  opened.pages = []
  chosen = null
  microphones = []
  heard = []
  capture = createMeetingCapture({
    onEvent: (event) => void heard.push(event),
    onCrash: () => {},
    openSpeechSession: async () => ({ retryAfterMs: null }),
    microphone: () => chosen,
    onMicrophones: (found) => void microphones.push(found),
  })
  capture.start(0, false)
})

afterEach(() => {
  capture.abort()
  vi.useRealTimers()
})

it.each(['pause', 'halt'] as const)(
  'hears out a %s that comes while the page of an earlier pause would have been let go',
  async (how) => {
    void capture.pause()
    await advance(SECOND)
    capture.start(SECOND, false)
    heardOut(0)
    await advance(13.5 * SECOND)
    let over = false
    void capture[how]().then(() => {
      over = true
    })
    await advance(SECOND)
    expect(opened.pages[0].destroyed).toBe(false)
    expect(over).toBe(false)
    heardOut(1)
    await advance(0)
    expect(over).toBe(true)
  }
)

it('hears out a stop though the pause before it is heard out only now', async () => {
  void capture.pause()
  await advance(SECOND)
  capture.start(SECOND, false)
  await advance(0)
  let over = false
  void capture.halt().then(() => {
    over = true
  })
  await advance(0)
  heardOut(0)
  await advance(SECOND)
  expect(opened.pages[0].destroyed).toBe(false)
  expect(over).toBe(false)
  heardOut(1)
  await advance(0)
  expect(opened.pages[0].destroyed).toBe(true)
})

it('goes on hearing a meeting resumed before its pause was heard out', async () => {
  void capture.pause()
  await advance(SECOND)
  capture.start(SECOND, false)
  heardOut(0)
  await advance(60 * SECOND)
  expect(opened.pages[0].destroyed).toBe(false)
})

it('keeps the page of a paused meeting a while, but not for good', async () => {
  void capture.pause()
  await advance(0)
  heardOut(0)
  await advance(12 * SECOND)
  expect(opened.pages[0].destroyed).toBe(false)
  await advance(5 * SECOND)
  expect(opened.pages[0].destroyed).toBe(true)
})

it('does not wait for ever for a page that never answers', async () => {
  const stopped = capture.halt()
  await advance(5 * SECOND)
  await stopped
  expect(opened.pages[0].destroyed).toBe(true)
})

it('hears through the microphone chosen, and hands the ones the page sees to the menu alone', async () => {
  chosen = 'usb'
  capture.start(SECOND, false)
  capture.switchMicrophone(null)
  await advance(0)
  const [page] = opened.pages
  expect(page.commands.slice(1)).toEqual([
    { type: 'start', elapsedMs: SECOND, microphone: 'usb', keepAudio: false },
    { type: 'microphone', microphone: null },
  ])
  const found = [{ deviceId: 'usb', label: 'USB Mic' }]
  page.say({ type: 'microphones', microphones: found })
  expect(microphones).toEqual([found])
  expect(heard).toEqual([])
})
