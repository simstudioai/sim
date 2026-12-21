import type { DesktopMeetingRecording } from '@sim/desktop-bridge'
import { createDeferred } from '@sim/testing/helpers/deferred'
import type { MenuItemConstructorOptions } from 'electron'
import { beforeEach, describe, expect, it, vi } from 'vitest'

/** Electron's global shortcuts, where another app may already hold some. */
const keys = vi.hoisted(() => ({ bound: new Map<string, () => void>(), taken: new Set<string>() }))
const notifications = vi.hoisted(
  () =>
    [] as {
      title: string
      buttons: string[]
      click: () => void
      press: (button: string) => void
    }[]
)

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
    private acted = (_details: { actionIndex: number }) => {}
    constructor(private readonly options: { title: string; actions: { text: string }[] }) {}
    on(event: string, run: (details: { actionIndex: number }) => void) {
      if (event === 'click') this.clicked = () => run({ actionIndex: 0 })
      if (event === 'action') this.acted = run
    }
    show() {
      const buttons = this.options.actions.map(({ text }) => text)
      notifications.push({
        title: this.options.title,
        buttons,
        click: () => this.clicked(),
        press: (button) => this.acted({ actionIndex: buttons.indexOf(button) }),
      })
    }
    close() {}
  },
}))

/** The recording itself, which has its own tests: here only what is shown of it matters. */
const fake = vi.hoisted(() => ({
  deps: null as unknown as Record<
    'onAccess' | 'onRecording' | 'onSettled' | 'onMicrophones',
    (value: unknown) => void
  >,
  recording: null as unknown,
  access: null as unknown,
  calls: [] as string[],
  /** How Sim says each meeting's summary is coming along; an error when it cannot say. */
  summaries: new Map<string, unknown>(),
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
      hearing: () => null,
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
      switchMicrophone: (deviceId: string | null) => fake.calls.push(`use ${deviceId}`),
      readSummaryState: async ({ id }: { id: string }) => {
        const state = fake.summaries.get(id)
        if (state instanceof Error) throw state
        return state
      },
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

import { MeetingRequestError } from '@/main/meetings/client'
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
/** The routes opened in Sim's own window. */
let opened: (string | undefined)[]
/** How many times the app menu was asked to show something new. */
let menuChanges: number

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
  fake.summaries.clear()
  opened = []
  dialogs.shown = []
  dialogs.answer = 1
  pill.visible = false
  floating.visible = false
  trayShown = true
  onScreen = null
  microphone.onChange = null
  settings = { meetingRecordShortcut: RECORD, meetingHideShortcut: HIDE }
  menuChanges = 0
  meetings = createMeetings({
    config: {
      get: (key: string) => settings[key],
      set: (key: string, value: unknown) => {
        settings[key] = value
      },
    },
    origin: () => 'https://sim.test',
    appPages: () => [],
    onTrayChanged: () => {},
    onMenuChanged: () => {
      menuChanges += 1
    },
    readOrganizationId: async () => {
      if (onScreen === 'unknown') throw new Error('The workspace could not be read')
      return onScreen
    },
    isTrayShown: () => trayShown,
    openMainWindow: (route?: string) => opened.push(route),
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
      expect(meetings.meetingsMenu()).toBeNull()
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

/** An item of the app menu's Meetings submenu, by its label. */
function meetingsItem(label: string): MenuItemConstructorOptions | undefined {
  const submenu = meetings.meetingsMenu()?.submenu as MenuItemConstructorOptions[] | undefined
  return submenu?.find((item) => item.label === label)
}

describe('choosing a microphone', () => {
  const USB = { deviceId: 'usb', label: 'USB Mic' }
  const BUILT_IN = { deviceId: 'built-in', label: 'MacBook Pro Microphone' }
  const submenu = () => meetingsItem('Microphone')?.submenu as MenuItemConstructorOptions[]
  const items = () =>
    submenu()
      .filter(({ type, enabled }) => type !== 'separator' && enabled !== false)
      .map(({ label, checked }) => `${checked ? '✓ ' : ''}${label}`)

  it('lists the microphones the recorder saw, and switches to the one chosen at once', () => {
    allow(true)
    expect(menuChanges).toBe(1)
    expect(items()).toEqual(['✓ System Default'])
    fake.deps.onMicrophones([BUILT_IN, USB])
    expect(menuChanges).toBe(2)
    fake.deps.onMicrophones([BUILT_IN, USB])
    expect(menuChanges).toBe(2)
    expect(items()).toEqual(['✓ System Default', 'MacBook Pro Microphone', 'USB Mic'])

    submenu()[2].click?.({} as never, undefined, {} as never)
    expect(menuChanges).toBe(3)
    submenu()[2].click?.({} as never, undefined, {} as never)
    expect(fake.calls).toEqual(['use usb', 'use usb'])
    expect(menuChanges).toBe(3)
    expect(items()).toEqual(['System Default', 'MacBook Pro Microphone', '✓ USB Mic'])
  })

  it('finds the chosen microphone again by name once the recorder names it anew', () => {
    settings.meetingMicrophone = { deviceId: 'last-launch', label: USB.label }
    allow(true)
    const changes = menuChanges
    fake.deps.onMicrophones([BUILT_IN, USB])
    expect(fake.calls).toEqual(['use usb'])
    expect(menuChanges).toBe(changes + 1)
    expect(items()).toEqual(['System Default', 'MacBook Pro Microphone', '✓ USB Mic'])
  })

  it('does not guess between microphones of the same name', () => {
    settings.meetingMicrophone = { deviceId: 'last-launch', label: USB.label }
    allow(true)
    fake.deps.onMicrophones([USB, { deviceId: 'usb-2', label: USB.label }])
    expect(fake.calls).toEqual([])
  })

  it('keeps a chosen microphone that is unplugged, for when it is back', () => {
    settings.meetingMicrophone = USB
    allow(true)
    fake.deps.onMicrophones([BUILT_IN])
    expect(items()).toEqual(['System Default', 'MacBook Pro Microphone', '✓ USB Mic'])

    const changes = menuChanges
    submenu()[0].click?.({} as never, undefined, {} as never)
    expect(menuChanges).toBe(changes + 1)
    expect(items()).toEqual(['✓ System Default', 'MacBook Pro Microphone'])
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

  it('asks before ending a recording on another Mac', async () => {
    allow(true)
    const inTheWay = { id: 'm', title: 'Standup', startedAt: RECORDING.startedAt }
    fake.answers = [{ ok: false, reason: 'recording_elsewhere', activeMeeting: inTheWay }]
    await press()
    expect(dialogs.shown).toEqual(["You're recording on another Mac"])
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

  it('goes once what the person stopped is saved, leaving Resume in the menu bar', () => {
    allow(true)
    show({})
    show({ phase: 'saving', cannotSave: true })
    expect(pill.visible).toBe(true)
    show({ phase: 'stopped', resumableUntil: new Date(Date.now() + 60_000).toISOString() })
    expect(pill.visible).toBe(false)
    expect(trayLabels()).toContain('Resume Recording')
  })

  it('tells of a recording that stopped by itself until it can no longer be resumed', () => {
    allow(true)
    const resumableUntil = new Date(Date.now() + 30 * 60_000).toISOString()
    show({ phase: 'stopped', notice: 'call_ended', resumableUntil })
    vi.advanceTimersByTime(30 * 60_000 - 1)
    expect(pill.visible).toBe(true)
    vi.advanceTimersByTime(1)
    expect(pill.visible).toBe(false)
  })

  it('tells for a minute of a recording that stopped by itself for good', () => {
    allow(true)
    show({})
    show({ phase: 'stopped', notice: 'deleted' })
    vi.advanceTimersByTime(60_000 - 1)
    expect(pill.visible).toBe(true)
    vi.advanceTimersByTime(1)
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

  const titles = () => notifications.map(({ title }) => title)

  it('asks whether it is still recording by notification, once, only while the pill is not asking', () => {
    allow(true)
    show({})
    show({ prompt: 'still_recording' })
    expect([titles(), pill.visible]).toEqual([[], true])
    show({ prompt: 'still_recording', cannotSave: true, unsentLines: 3 })
    show({ prompt: 'still_recording', cannotSave: true, unsentLines: 4 })
    expect(titles()).toEqual(['Still recording?'])
  })

  it('asks whether it is still recording by notification while the meeting window is open', () => {
    allow(true)
    show({})
    meetings.openWindow()
    show({ prompt: 'still_recording' })
    expect(titles()).toEqual(['Still recording?'])
  })

  describe('the offer to record', () => {
    const FACETIME = { pid: 11, bundleId: 'com.apple.FaceTime', input: true, output: true }
    /** A call in this app that goes on long enough to be offered, then ends. */
    const call = (app: typeof ZOOM) => {
      microphone.onChange?.([app])
      vi.advanceTimersByTime(5_000)
      microphone.onChange?.([])
      vi.advanceTimersByTime(61_000)
    }
    const askToRecord = (checked: boolean) =>
      meetingsItem('Ask to Record Calls')?.click?.({ checked } as never, undefined, {} as never)

    it('is not made again for an app the person said not to ask about', () => {
      allow(true)
      call(ZOOM)
      expect(notifications.map(({ buttons }) => buttons)).toEqual([
        ['Record', "Don't ask for Zoom"],
      ])
      notifications[0].press("Don't ask for Zoom")
      call(ZOOM)
      expect(notifications).toHaveLength(1)
      call(FACETIME)
      expect(notifications[1]?.buttons).toEqual(['Record', "Don't ask for FaceTime"])
    })

    it('is never made while turned off, and is made again once turned on', () => {
      allow(true)
      askToRecord(false)
      expect(meetingsItem('Ask to Record Calls')?.checked).toBe(false)
      call(ZOOM)
      expect(notifications).toHaveLength(0)

      askToRecord(true)
      expect(meetingsItem('Ask to Record Calls')?.checked).toBe(true)
      call(ZOOM)
      expect(notifications).toHaveLength(1)
    })

    it('is made again for one muted app once unmuted, and not for the others', () => {
      allow(true)
      expect(meetingsItem('Muted Apps')).toBeUndefined()
      call(ZOOM)
      notifications[0].press("Don't ask for Zoom")
      call(FACETIME)
      notifications[1].press("Don't ask for FaceTime")
      const muted = () => meetingsItem('Muted Apps')?.submenu as MenuItemConstructorOptions[]
      expect(muted().map(({ label }) => label)).toEqual([
        'Ask Again in Zoom',
        'Ask Again in FaceTime',
      ])

      muted()[0].click?.({} as never, undefined, {} as never)
      expect(muted().map(({ label }) => label)).toEqual(['Ask Again in FaceTime'])
      call(FACETIME)
      expect(notifications).toHaveLength(2)
      call(ZOOM)
      expect(notifications).toHaveLength(3)
    })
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

describe('the summary of a meeting that stopped', () => {
  const waiting = { title: 'Meeting on Jan 1', status: 'waiting' }
  const written = { title: 'Launch plan', status: 'written' }
  const titles = () => notifications.map(({ title }) => title)
  const READY = 'Your meeting summary is ready'
  const later = (ms: number) => vi.advanceTimersByTimeAsync(ms)

  const over = () => fake.deps.onSettled({ organizationId: 'org-1', id: 'meeting-1' })

  beforeEach(() => {
    allow(true)
    show({})
  })

  it('is told of once, when it is there, and opens the meeting', async () => {
    fake.summaries.set('meeting-1', waiting)
    over()
    await later(30_000)
    expect(titles()).toEqual([])
    fake.summaries.set('meeting-1', written)
    await later(10 * 60_000)
    expect(titles()).toEqual([READY])
    notifications[0].click()
    expect(opened).toEqual(['/o/org-1/meetings/meeting-1'])
  })

  it('is still told of while the next meeting is recorded', async () => {
    fake.summaries.set('meeting-1', waiting)
    over()
    show({ meetingId: 'meeting-2' })
    await later(5_000)
    fake.summaries.set('meeting-1', written)
    await later(10_000)
    expect(titles()).toEqual([READY])
  })

  it('is not waited for once the meeting goes on, or the person signs out', async () => {
    fake.summaries.set('meeting-1', waiting)
    over()
    show({ phase: 'recording', capture: 2 })
    fake.summaries.set('meeting-1', written)
    await later(60_000)
    expect(titles()).toEqual([])

    over()
    allow(false)
    await later(60_000)
    expect(titles()).toEqual([])
  })

  it('is not told of when the meeting goes on while Sim is being asked', async () => {
    const answer = createDeferred<unknown>()
    fake.summaries.set('meeting-1', answer.promise)
    over()
    await later(10_000)
    show({ phase: 'recording', capture: 2 })
    answer.resolve(written)
    await later(60_000)
    expect(titles()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is still told of when the Mac slept through it and wakes up offline', async () => {
    fake.summaries.set('meeting-1', new MeetingRequestError('unreachable', 'offline'))
    over()
    vi.setSystemTime(Date.now() + 60 * 60_000)
    await later(10_000)
    fake.summaries.set('meeting-1', written)
    await later(60_000)
    expect(titles()).toEqual([READY])
  })

  it('is waited for through a lost connection, and says when it failed', async () => {
    fake.summaries.set('meeting-1', new MeetingRequestError('unreachable', 'offline'))
    over()
    await later(60_000)
    expect(titles()).toEqual([])
    fake.summaries.set('meeting-1', { title: 'Meeting on Jan 1', status: 'failed' })
    await later(60_000)
    expect(titles()).toEqual(["The meeting summary couldn't be written"])
  })

  it('is not waited for without end', async () => {
    fake.summaries.set('meeting-1', waiting)
    over()
    await later(25 * 60_000)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('is told of by nothing when there is none to come', async () => {
    fake.summaries.set('meeting-1', { title: 'Meeting on Jan 1', status: 'none' })
    over()
    await later(60_000)
    expect(titles()).toEqual([])
    expect(vi.getTimerCount()).toBe(0)
  })
})
