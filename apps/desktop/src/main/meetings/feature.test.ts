import type { DesktopMeetingRecording } from '@sim/desktop-bridge'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Electron's global shortcuts, where another app may already hold some. */
const keys = vi.hoisted(() => ({ bound: new Map<string, () => void>(), taken: new Set<string>() }))
const notifications = vi.hoisted(() => [] as { title: string; click: () => void }[])

vi.mock('electron', async () => ({
  ...(await import('@/test/electron-mock')),
  globalShortcut: {
    register: (key: string, run: () => void) => {
      if (keys.taken.has(key) || keys.bound.has(key)) return false
      keys.bound.set(key, run)
      return true
    },
    unregister: (key: string) => keys.bound.delete(key),
    isRegistered: (key: string) => keys.bound.has(key),
  },
  Notification: class {
    static isSupported = () => true
    private clicked = () => {}
    constructor(private readonly options: { title: string }) {}
    on(event: string, run: () => void) {
      if (event === 'click') this.clicked = run
    }
    show() {
      notifications.push({ title: this.options.title, click: () => this.clicked() })
    }
    close() {}
  },
}))

/** The recording itself, which has its own tests: here only what is shown of it matters. */
const fake = vi.hoisted(() => ({
  deps: null as unknown as Record<'onAccess' | 'onRecording', (value: unknown) => void>,
  recording: null as unknown,
  access: null as unknown,
  calls: [] as string[],
  /** What Sim answers the next starts with; a start goes through once these run out. */
  answers: [] as unknown[],
}))
/** What the person is told, and how they answer. */
const dialogs = vi.hoisted(() => ({ shown: [] as string[], answer: 1 }))
vi.mock('@/main/dialogs', () => ({
  showShellDialog: async ({ message }: { message: string }) => {
    dialogs.shown.push(message)
    return { response: dialogs.answer, checkboxChecked: false }
  },
}))
vi.mock('@/main/meetings/service', () => ({
  createMeetingService: (deps: typeof fake.deps) => {
    fake.deps = deps
    const call = (name: string) => async (input?: { organizationId?: string }) => {
      fake.calls.push(input?.organizationId ? `${name} in ${input.organizationId}` : name)
      return { ok: true }
    }
    return {
      getRecording: () => fake.recording,
      access: () => fake.access,
      isRecording: () =>
        ['recording', 'paused'].includes(
          (fake.recording as { phase?: string } | null)?.phase ?? ''
        ),
      record: async (input: { organizationId: string; takeover?: boolean }) => {
        const taking = input.takeover ? ', taking over' : ''
        fake.calls.push(`record in ${input.organizationId}${taking}`)
        return fake.answers.shift() ?? { ok: true }
      },
      resume: call('resume'),
      pause: call('pause'),
      stop: call('stop'),
      keepRecording: call('keepRecording'),
      askStillRecording: call('ask'),
      callWentOn: call('went on'),
    }
  },
}))
const pill = vi.hoisted(() => ({ visible: false }))
vi.mock('@/main/meetings/pill', () => ({
  MeetingPill: class {
    show() {
      pill.visible = true
    }
    hide() {
      pill.visible = false
    }
  },
}))
/** As the real window does: showing, hiding and closing it, by any means, each report it. */
const floating = vi.hoisted(() => ({ visible: false, closeWindow: () => {} }))
vi.mock('@/main/meetings/window', () => ({
  MeetingWindow: class {
    constructor(private readonly deps: { onShown(): void; onHidden(): void; onClosed(): void }) {
      floating.closeWindow = () => this.close()
    }
    get visible() {
      return floating.visible
    }
    open() {
      floating.visible = true
      this.deps.onShown()
    }
    hide() {
      floating.visible = false
      this.deps.onHidden()
    }
    close() {
      floating.visible = false
      this.deps.onClosed()
    }
    webContents() {
      return null
    }
  },
}))
const microphone = vi.hoisted(() => ({ onChange: null as ((users: unknown[]) => void) | null }))
vi.mock('@/main/meetings/audio-use', () => ({
  watchAudioUse: (onChange: (users: unknown[]) => void) => {
    microphone.onChange = onChange
    return () => {
      microphone.onChange = null
    }
  },
}))

import { createMeetings, type MeetingsDeps } from '@/main/meetings/feature'

const RECORD = 'Control+Alt+R'
const HIDE = 'Control+Alt+H'
const ZOOM = { pid: 10, bundleId: 'us.zoom.xos', input: true, output: true }
const RECORDING: DesktopMeetingRecording = {
  organizationId: 'org-1',
  meetingId: 'meeting-1',
  title: 'Standup',
  phase: 'recording',
  startedAt: '2026-01-01T10:00:00.000Z',
  elapsedMs: 0,
  capture: 1,
  tracks: { me: 'live', others: 'live' },
  connection: 'online',
  unsentLines: 0,
  notice: null,
  prompt: null,
  resumableUntil: null,
}

let settings: Record<string, unknown>
let trayShown: boolean
/** The organization of what is on screen; `unknown` when it cannot be read. */
let onScreen: string | null
let meetings: ReturnType<typeof createMeetings>

function allow(allowed: boolean): void {
  fake.access = allowed ? { organizationId: 'org-1' } : null
  fake.deps.onAccess(fake.access)
}

function show(change: Partial<DesktopMeetingRecording> | null): void {
  fake.recording = change && { ...RECORDING, ...change }
  fake.deps.onRecording(fake.recording)
}

const trayLabels = () => meetings.trayItems().map(({ label }) => label)

beforeEach(() => {
  vi.useFakeTimers()
  keys.bound.clear()
  keys.taken.clear()
  notifications.length = 0
  fake.recording = null
  fake.access = null
  fake.calls = []
  fake.answers = []
  dialogs.shown = []
  dialogs.answer = 1
  pill.visible = false
  floating.visible = false
  trayShown = true
  onScreen = null
  microphone.onChange = null
  settings = { meetingRecordShortcut: RECORD, meetingHideShortcut: HIDE }
  meetings = createMeetings({
    config: { get: (key: string) => settings[key], set: () => {} },
    origin: () => 'https://sim.test',
    appPages: () => [],
    onTrayChanged: () => {},
    readOrganizationId: async () => {
      if (onScreen === 'unknown') throw new Error('The workspace could not be read')
      return onScreen
    },
    isTrayShown: () => trayShown,
    preferences: () => ({ notificationsEnabled: true, notificationSounds: false }),
    panelHost: {},
  } as unknown as MeetingsDeps)
})

describe('for someone who may not record', () => {
  it('shows, binds and watches nothing, before and after', () => {
    const nothing = () => {
      expect(trayLabels()).toEqual([])
      expect(meetings.shortcuts()).toBeNull()
      expect(keys.bound.size).toBe(0)
      expect(microphone.onChange).toBeNull()
    }
    meetings.bindShortcuts()
    nothing()
    allow(true)
    expect(trayLabels()).toEqual(['Record Meeting'])
    expect([...keys.bound.keys()]).toEqual([RECORD, HIDE])
    expect(microphone.onChange).not.toBeNull()
    allow(false)
    nothing()
  })

  it('still lets a recording under way be stopped', () => {
    allow(true)
    show({})
    allow(false)
    expect(trayLabels()).toContain('Stop Recording')
  })
})

describe('shortcuts', () => {
  it('says when another app has one, and recovers when it is changed', () => {
    keys.taken.add(RECORD)
    allow(true)
    expect(meetings.shortcuts()?.record).toEqual({ shortcut: RECORD, available: false })
    expect(meetings.shortcuts()?.hide.available).toBe(true)

    settings.meetingRecordShortcut = 'Control+Shift+R'
    meetings.bindShortcuts()
    expect(meetings.shortcuts()?.record.available).toBe(true)
    expect([...keys.bound.keys()].sort()).toEqual([HIDE, 'Control+Shift+R'].sort())
  })

  it('never binds one that is not on offer, whatever the settings file says', () => {
    settings.meetingRecordShortcut = 'Command+Q'
    allow(true)
    expect(keys.bound.has('Command+Q')).toBe(false)
  })

  it('starts, and then stops', async () => {
    allow(true)
    keys.bound.get(RECORD)?.()
    await vi.advanceTimersByTimeAsync(0)
    show({})
    keys.bound.get(RECORD)?.()
    expect(fake.calls).toEqual(['record in org-1', 'stop'])
  })

  it('shrinks the window to the pill, then hides the pill, then shows it', () => {
    allow(true)
    show({})
    meetings.openWindow()
    const hide = keys.bound.get(HIDE)
    hide?.()
    expect([floating.visible, pill.visible]).toEqual([false, true])
    hide?.()
    expect(pill.visible).toBe(false)
    hide?.()
    expect(pill.visible).toBe(true)
  })
})

it('records for the organization on screen when asked, not the one found earlier', async () => {
  allow(true)
  onScreen = 'org-2'
  keys.bound.get(RECORD)?.()
  await vi.advanceTimersByTimeAsync(0)
  expect(fake.calls).toEqual(['record in org-2'])
})

describe('recording', () => {
  const press = async () => {
    keys.bound.get(RECORD)?.()
    await vi.advanceTimersByTimeAsync(0)
  }

  it('records into no organization when it cannot tell which is on screen, and says so', async () => {
    allow(true)
    onScreen = 'unknown'
    await press()
    expect(fake.calls).toEqual([])
    expect(dialogs.shown).toEqual(["Can't reach Sim. Check your connection and try again."])
  })

  it.each([
    [false, "You're recording on another Mac."],
    [true, "You're already recording on this Mac."],
  ])('asks before ending a recording in the way (on this Mac: %s)', async (onThisDevice, asked) => {
    allow(true)
    const inTheWay = { id: 'm', title: 'Standup', startedAt: RECORDING.startedAt, onThisDevice }
    fake.answers = [{ ok: false, reason: 'recording_elsewhere', activeMeeting: inTheWay }]
    await press()
    expect(dialogs.shown).toEqual([asked])
    expect(fake.calls).toEqual(['record in org-1'])

    fake.answers = [{ ok: false, reason: 'recording_elsewhere', activeMeeting: inTheWay }]
    dialogs.answer = 0
    await press()
    expect(fake.calls).toEqual([
      'record in org-1',
      'record in org-1',
      'record in org-1, taking over',
    ])
  })

  it('says why it could not start', async () => {
    allow(true)
    fake.answers = [{ ok: false, reason: 'out_of_usage' }]
    await press()
    expect(dialogs.shown).toEqual(['Your organization is out of Sim usage.'])
  })
})

describe('the pill', () => {
  it('cannot be hidden while it is all that shows a recording', () => {
    allow(true)
    trayShown = false
    show({})
    keys.bound.get(HIDE)?.()
    expect(pill.visible).toBe(true)
    show({ phase: 'stopped', resumableUntil: new Date(Date.now() + 60_000).toISOString() })
    expect(pill.visible).toBe(false)
  })

  it('comes back when the menu bar icon goes, and to ask a question', () => {
    allow(true)
    show({})
    keys.bound.get(HIDE)?.()
    expect(pill.visible).toBe(false)
    show({ prompt: 'still_recording' })
    expect(pill.visible).toBe(true)
    keys.bound.get(HIDE)?.()
    trayShown = false
    meetings.trayChanged()
    expect(pill.visible).toBe(true)
  })

  it('stays hidden through what the person knows, but not through the recording ending', () => {
    allow(true)
    show({})
    keys.bound.get(HIDE)?.()
    show({ connection: 'reconnecting' })
    expect(pill.visible).toBe(false)
    show({ phase: 'stopped', notice: 'call_ended' })
    expect(pill.visible).toBe(true)
  })

  it('makes way for the meeting window, and comes back when the window is closed', () => {
    allow(true)
    show({})
    expect(pill.visible).toBe(true)
    meetings.openWindow()
    expect([floating.visible, pill.visible]).toEqual([true, false])
    floating.closeWindow()
    expect(pill.visible).toBe(true)
  })

  it('stays away when the window is closed once the recording has stopped', () => {
    allow(true)
    show({ phase: 'stopped', resumableUntil: new Date(Date.now() + 60_000).toISOString() })
    meetings.openWindow()
    expect(pill.visible).toBe(false)
    floating.closeWindow()
    expect(pill.visible).toBe(false)
  })

  it('goes once a stopped meeting can no longer be resumed', () => {
    allow(true)
    show({ phase: 'stopped', resumableUntil: new Date(Date.now() + 60_000).toISOString() })
    expect(pill.visible).toBe(true)
    vi.advanceTimersByTime(60_000)
    expect(pill.visible).toBe(false)
  })
})

describe('calls', () => {
  it('offers to record one, and records only when asked to', async () => {
    allow(true)
    microphone.onChange?.([ZOOM])
    vi.advanceTimersByTime(5_000)
    expect(notifications).toHaveLength(1)
    expect(fake.calls).toEqual([])
    notifications[0].click()
    await vi.advanceTimersByTimeAsync(0)
    expect(fake.calls).toEqual(['record in org-1'])
  })

  it('asks, and does not ask again once told to keep recording', () => {
    allow(true)
    microphone.onChange?.([ZOOM])
    show({})
    vi.advanceTimersByTime(10 * 60_000)
    microphone.onChange?.([{ ...ZOOM, input: false }])
    vi.advanceTimersByTime(60_000)
    expect(fake.calls).toEqual(['ask'])
    void meetings.keepRecording()
    vi.advanceTimersByTime(60_000)
    microphone.onChange?.([])
    vi.advanceTimersByTime(60_000)
    expect(fake.calls).toEqual(['ask', 'keepRecording'])
  })

  it('stops the recording when the call is over', () => {
    allow(true)
    microphone.onChange?.([ZOOM])
    show({})
    vi.advanceTimersByTime(10 * 60_000)
    microphone.onChange?.([])
    vi.advanceTimersByTime(60_000)
    expect(fake.calls).toEqual(['stop'])
  })
})
