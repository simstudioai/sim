import {
  type DesktopMeetingActionResult,
  type DesktopMeetingMicrophones,
  type DesktopMeetingRecording,
  type DesktopMeetingTranscriptEvent,
  type DesktopPreferences,
  MEETING_REFUSALS,
} from '@sim/desktop-bridge'
import { isRecordLike } from '@sim/utils/object'
import type { MenuItemConstructorOptions, Session, WebContents } from 'electron'
import { app, powerMonitor, systemPreferences } from 'electron'
import type { ConfigStore } from '@/main/config'
import { readMeetingShortcut } from '@/main/desktop-settings'
import { showShellDialog } from '@/main/dialogs'
import { GlobalShortcut } from '@/main/global-shortcut'
import type { HostedPanelHost } from '@/main/hosted-panel'
import { watchAudioUse } from '@/main/meetings/audio-use'
import { CalendarWatch, eventKey } from '@/main/meetings/calendar-watch'
import { postCallNotice } from '@/main/meetings/call-notice'
import { CallWatcher } from '@/main/meetings/call-watcher'
import {
  type CalendarEventReference,
  meetingRoute,
  type MeetingTarget,
} from '@/main/meetings/client'
import { askConsent } from '@/main/meetings/consent'
import { MeetingNotifier } from '@/main/meetings/notifier'
import type { Organization } from '@/main/meetings/organizations'
import { MeetingPill } from '@/main/meetings/pill'
import { openCallAudioSettings, openMicrophoneSettings } from '@/main/meetings/privacy-settings'
import { createMeetingService } from '@/main/meetings/service'
import { callTargets } from '@/main/meetings/speaker-apps'
import { SpeakerNamesAsk } from '@/main/meetings/speaker-permission'
import { loadSpeakerReader, SpeakerWatch } from '@/main/meetings/speaker-watch'
import { SummaryWatch } from '@/main/meetings/summary-watch'
import { MeetingWindow } from '@/main/meetings/window'
import { CONSENT, type MeetingOffer, offerView, pillView } from '@/main/meetings/wording'
import { isAppOrigin } from '@/main/navigation'
import type { Microphone } from '@/shared/meeting-capture'
import type { PillCommand } from '@/shared/meeting-pill'

/** Colors the dot beside Sim's icon in the menu bar. */
const RED_DOT = '\u001b[31m●\u001b[0m'
const PAUSED_DOT = '○'
/** The least time the pill tells of a recording that stopped by itself. */
const NOTICE_MS = 60_000

/** Only what names the event, for Sim to find it again on the person's own calendar. */
const eventReference = ({ provider, calendarId, eventId }: CalendarEventReference) => ({
  provider,
  calendarId,
  eventId,
})

/** Under way, or still being saved. */
const isUnfinished = (recording: DesktopMeetingRecording | null) =>
  recording !== null && recording.phase !== 'stopped'

/** Whether a process is still there. */
function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return isRecordLike(error) && error.code === 'EPERM'
  }
}

export interface MeetingsDeps {
  userDataPath: string
  config: ConfigStore
  origin: () => string
  appSession: () => Session
  accountDataAvailable: () => boolean
  readOrganizationId: (sessionOrganizationId?: string | null) => Promise<string | null>
  readOrganizations: () => Promise<Organization[]>
  /** Whether Sim's icon is in the menu bar, where a recording shows. */
  isTrayShown: () => boolean
  /** The pages of Sim's own that are open in full windows. */
  appPages: () => WebContents[]
  openMainWindow: (route?: string) => void
  /** Something the tray shows has changed. */
  onTrayChanged: () => void
  /** Something the app menu shows has changed. */
  onMenuChanged: () => void
  preferences: () => DesktopPreferences
  panelHost: HostedPanelHost
}

/**
 * Everything this Mac does about meetings: the recording itself, and the pill, window, tray
 * items, notifications and shortcuts that show and control it. Until Sim says this person can
 * record, none of it can be seen.
 */
export function createMeetings(deps: MeetingsDeps) {
  const { config } = deps
  /** The person hid the pill, until there is something new to show. */
  let pillHidden = false
  let noticeUntil = 0
  let hasAnswer = false
  let shownRecording: DesktopMeetingRecording | null = null
  let pillTimer: NodeJS.Timeout | null = null
  let stopWatchingCalls: (() => void) | null = null
  /** The prompt a notification is up for. */
  let notified: DesktopMeetingRecording['prompt'] = null
  /** The microphones the recorder last saw; none until it has been open. */
  let microphones: Microphone[] = []
  /** What the pill offers to record, until the person answers, it is over, or a recording starts. */
  let offer: MeetingOffer | null = null
  /** Recordings asked for that have yet to start, or fail to. */
  let starting = 0

  const notifier = new MeetingNotifier({ preferences: deps.preferences })
  /** Apart from what is asked about a recording, which comes and goes while one waits. */
  const summaryNotifier = new MeetingNotifier({ preferences: deps.preferences })

  const service = createMeetingService({
    userDataPath: deps.userDataPath,
    origin: deps.origin,
    appSession: deps.appSession,
    accountDataAvailable: deps.accountDataAvailable,
    readOrganizationId: deps.readOrganizationId,
    readOrganizations: deps.readOrganizations,
    askConsent,
    postNotice: (keepsAudio, signal) =>
      postCallNotice(calls.callApps(), CONSENT.notice(keepsAudio), signal),
    onRecording: showRecording,
    onSettled: (meeting) => summaries.start(meeting),
    onTranscript: (event: DesktopMeetingTranscriptEvent) => {
      for (const page of pages()) page.send('meetings:transcript', event)
    },
    microphone: () => config.get('meetingMicrophone')?.deviceId ?? null,
    takeSpeakerTurns: (meetingId, final) => speakerWatch.take(meetingId, final),
    onMicrophones: (found) => {
      const changed =
        found.length !== microphones.length ||
        found.some(({ deviceId, label }, index) => {
          const was = microphones[index]
          return deviceId !== was.deviceId || label !== was.label
        })
      microphones = found
      // The recorder's devices are named afresh each launch, so a chosen one is found by its name,
      // where that name is no other microphone's too.
      const chosen = config.get('meetingMicrophone')
      const named = found.filter(({ label }) => label === chosen?.label)
      const missing = chosen && !found.some(({ deviceId }) => deviceId === chosen.deviceId)
      if (missing && named.length === 1) chooseMicrophone(named[0].deviceId)
      else if (changed) microphonesChanged()
    },
    onAccess: (access) => {
      stopWatchingCalls?.()
      calls.reset()
      stopWatchingCalls = access ? watchAudioUse((users) => calls.update(users)) : null
      calls.recordingChanged()
      calendar.stop()
      withdrawOffer()
      watchCalendar()
      if (!access) {
        closeNotification()
        summaryNotifier.close()
        summaries.clear()
      }
      bindShortcuts()
      deps.onTrayChanged()
      deps.onMenuChanged()
    },
  })

  const summaries = new SummaryWatch({
    read: (meeting) => service.readSummaryState(meeting),
    onWritten: (meeting, title) => notifySummary(meeting, 'Your meeting summary is ready', title),
    onFailed: (meeting, title) =>
      notifySummary(meeting, "The meeting summary couldn't be written", title),
  })

  const calls = new CallWatcher({
    isRecording: () => service.isRecording(),
    simPids: () => new Set(app.getAppMetrics().map((process) => process.pid)),
    onCall: (name) => {
      if (config.get('meetingCallPrompt') === false) return
      if (config.get('meetingCallPromptMuted')?.includes(name)) return
      // Not over a recording still being saved, which the pill is telling of.
      if (isUnfinished(service.getRecording())) return
      // The calendar's offer stands for the meeting this call is of, answered or not, until it ends.
      if (calendar.isOffered()) return
      offerToRecord({ app: name })
    },
    onCallOver: (name) => {
      if (offer && 'app' in offer && offer.app === name) withdrawOffer()
    },
    onCallEnded: () => void service.stop('call_ended'),
    onCallQuiet: () => service.askStillRecording(),
    onCallBack: () => service.callWentOn(),
    isRunning,
  })

  const calendar = new CalendarWatch({
    read: async () => {
      const access = service.access()
      return access
        ? service.listUpcomingEvents(access.organizationId)
        : { events: [], complete: true }
    },
    onStarting: (event) => {
      // Not over a recording, one starting or one still being saved, nor another meeting's offer;
      // it is offered once those are gone. An offer for a call gives way to it.
      if (starting > 0 || isUnfinished(service.getRecording()) || (offer && 'event' in offer)) {
        return false
      }
      offerToRecord({ event })
      return true
    },
    onEnded: (event) => {
      if (offer && 'event' in offer && eventKey(offer.event) === eventKey(event)) withdrawOffer()
    },
  })

  const speakerReader = loadSpeakerReader()
  const speakerWatch = new SpeakerWatch({
    reader: speakerReader,
    isEnabled: () => config.get('meetingSpeakerNames') === true,
    callApps: () => calls.callApps(),
    now: () => service.hearing(),
  })
  const speakerNamesAsk = new SpeakerNamesAsk({
    choice: () => config.get('meetingSpeakerNames'),
    choose: chooseSpeakerNames,
    inSupportedCall: () => callTargets(calls.callApps()).length > 0,
    isTrusted: () => systemPreferences.isTrustedAccessibilityClient(false),
    requestAccess: () => systemPreferences.isTrustedAccessibilityClient(true),
  })

  const pill = new MeetingPill({
    position: {
      get: () => config.get('meetingPillPosition'),
      set: (position) => config.set('meetingPillPosition', position),
    },
    onCommand: runPillCommand,
  })

  const meetingWindow = new MeetingWindow({
    ...deps.panelHost,
    origin: deps.origin,
    docked: {
      get: () => config.get('meetingWindowDocked') === true,
      set: (docked) => config.set('meetingWindowDocked', docked),
    },
    openPage: deps.openMainWindow,
    onAnswer: () => {
      hasAnswer = !meetingWindow.visible
      showPill()
    },
    onShown: () => {
      hasAnswer = false
      showPill()
    },
    onHidden: restorePill,
    // Quitting closes it after ending the recording, so only a recording under way needs the pill.
    onClosed: () => {
      if (service.isRecording()) restorePill()
    },
  })

  const shortcuts = {
    record: new GlobalShortcut('record a meeting', () => {
      if (service.isRecording()) void service.stop()
      else void record()
    }),
    hide: new GlobalShortcut('hide a meeting', () => {
      if (meetingWindow.visible) {
        meetingWindow.hide()
        return
      }
      pillHidden = !pillHidden
      showPill()
    }),
  }

  /** The pages that follow the recording. */
  function pages(): WebContents[] {
    const own = meetingWindow.webContents()
    const all = own ? [...deps.appPages(), own] : deps.appPages()
    return all.filter((page) => isAppOrigin(page.getURL(), deps.origin()))
  }

  function showRecording(recording: DesktopMeetingRecording | null): void {
    const before = shownRecording
    shownRecording = recording
    for (const page of pages()) page.send('meetings:recording', recording)
    calls.recordingChanged()
    speakerWatch.update()
    // Only where the meeting app can be read, so never where it cannot.
    if (speakerReader) speakerNamesAsk.recordingChanged(service.isRecording())

    const isNew =
      recording?.meetingId !== before?.meetingId || recording?.capture !== before?.capture
    // Hiding it is no reason not to hear that the recording started, or ended by itself.
    const told = recording?.notice && recording.notice !== before?.notice
    if (told) noticeUntil = Date.now() + NOTICE_MS
    if (isNew || told) pillHidden = false
    if (recording?.prompt === 'still_recording') pillHidden = false
    if (isNew) hasAnswer = false
    if (isNew && recording?.phase === 'recording') {
      closeNotification()
      offer = null
    }
    if (isNew) calendar.recording(recording ? Date.parse(recording.startedAt) : null)
    // A meeting that began during the recording may be offered now.
    if (isUnfinished(before) && !isUnfinished(recording)) calendar.retry()
    if (!recording) meetingWindow.close()
    showPill()
    if (isNew || recording?.phase !== before?.phase) deps.onTrayChanged()
    if (recording?.phase === 'recording') summaries.stop(recording.meetingId)
  }

  function notifySummary(meeting: MeetingTarget, title: string, meetingTitle: string): void {
    summaryNotifier.show({
      title,
      body: meetingTitle,
      actions: [{ label: 'Open meeting', run: () => deps.openMainWindow(meetingRoute(meeting)) }],
    })
  }

  function closeNotification(): void {
    notified = null
    notifier.close()
  }

  /** Tells of a recording's prompt by notification, once for as long as it stands. */
  function notifyPrompt(prompt: DesktopMeetingRecording['prompt']): void {
    if (prompt === notified) return
    notified = prompt
    if (prompt === 'still_recording') {
      notifier.show({
        title: 'Still recording?',
        actions: [{ label: 'Keep recording', run: keepRecording }],
      })
    } else if (prompt === 'stopping_soon') {
      notifier.show({ title: 'Recording stops in 10 minutes' })
    } else {
      notifier.close()
    }
  }

  /** Offers to record by the pill, which stays until the person answers. Never records by itself. */
  function offerToRecord(next: MeetingOffer): void {
    offer = next
    showPill()
  }

  /** Takes the offer down, and offers a meeting it kept back, if there is one. */
  function withdrawOffer(): void {
    if (!offer) return
    offer = null
    calendar.retry()
    showPill()
  }

  /** Looks for meetings about to begin while Sim may offer to record them. */
  function watchCalendar(): void {
    if (service.access() && config.get('meetingCallPrompt') !== false) calendar.start()
    else calendar.stop()
  }

  /** The pill again, in place of a meeting window that has gone. */
  function restorePill(): void {
    pillHidden = false
    showPill()
  }

  function showPill(): void {
    if (pillTimer) clearTimeout(pillTimer)
    pillTimer = null
    const recording = service.getRecording()
    const resumableAt = recording?.resumableUntil ? Date.parse(recording.resumableUntil) : 0
    // A Stop the person pressed needs no telling once saved; one that came by itself does, for a while.
    const shownMs = recording?.notice ? Math.max(resumableAt, noticeUntil) - Date.now() : 0
    const over = recording?.phase === 'stopped' && shownMs <= 0
    // Something must always show that a recording is under way; the meeting window does too.
    const hidden =
      meetingWindow.visible || (pillHidden && (deps.isTrayShown() || !service.isRecording()))
    const shown = offer
      ? offerView(offer)
      : recording && !over && !hidden
        ? pillView(recording, hasAnswer)
        : null
    // The pill asks "Still recording?" itself while it shows the question; nothing else does.
    const pillAsks = shown?.message?.actions.some(({ command }) => command === 'keep-recording')
    notifyPrompt(pillAsks ? null : (recording?.prompt ?? null))
    if (!shown) {
      pill.hide()
      return
    }
    pill.show(shown)
    if (shownMs > 0) pillTimer = setTimeout(showPill, shownMs)
  }

  function runPillCommand(command: PillCommand): void {
    switch (command) {
      case 'pause':
        service.pause()
        break
      case 'resume':
        void resume()
        break
      case 'stop':
        void service.stop()
        break
      case 'open':
        openWindow()
        break
      case 'dismiss':
        pillHidden = true
        showPill()
        break
      case 'keep-recording':
        keepRecording()
        break
      case 'retry-me':
        service.retryTrack('me')
        break
      case 'retry-others':
        service.retryTrack('others')
        break
      case 'sign-in':
        deps.openMainWindow()
        break
      case 'microphone-settings':
        void openMicrophoneSettings()
        break
      case 'call-audio-settings':
        void openCallAudioSettings()
        break
      case 'record': {
        const answered = offer
        if (!answered) break
        // Started first, so that no meeting held back is offered over it.
        void record('event' in answered ? eventReference(answered.event) : undefined)
        withdrawOffer()
        break
      }
      case 'not-now':
        withdrawOffer()
        break
      case 'mute-app':
        if (offer && 'app' in offer) muteCallPrompt(offer.app)
        withdrawOffer()
        break
    }
  }

  function keepRecording(): void {
    calls.keepRecording()
    service.keepRecording()
  }

  function openWindow(): void {
    const recording = service.getRecording()
    if (!recording) return
    meetingWindow.open({ organizationId: recording.organizationId, id: recording.meetingId })
  }

  /**
   * `calendarEvent`: the meeting it was offered as, for Sim to link the recording to. No meeting is
   * offered while it starts; once it has, or has not, one held back may be.
   */
  async function record(calendarEvent?: CalendarEventReference): Promise<void> {
    calendar.recordAsked(calendarEvent ?? null)
    starting += 1
    try {
      await startRecording(calendarEvent)
    } finally {
      starting -= 1
      calendar.retry()
    }
  }

  async function startRecording(
    calendarEvent?: CalendarEventReference,
    takeover = false
  ): Promise<void> {
    const access = service.access()
    if (!access) return
    let organizationId: string
    try {
      organizationId = (await deps.readOrganizationId()) ?? access.organizationId
    } catch {
      // Which organization is on screen cannot be told, and no other may be taken for it.
      return explain({ ok: false, reason: 'offline' })
    }
    const result = await service.record({ organizationId, takeover, calendarEvent })
    if (result.ok) return
    if (result.reason !== 'recording_elsewhere') return explain(result)
    const { response } = await showShellDialog({
      message: "You're recording on another Mac",
      detail: 'Recording here ends that one.',
      buttons: ['Record here', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
      floating: true,
    })
    if (response === 0) await startRecording(calendarEvent, true)
  }

  async function resume(): Promise<void> {
    await explain(await service.resume())
  }

  async function explain(result: DesktopMeetingActionResult): Promise<void> {
    const message = result.ok ? undefined : MEETING_REFUSALS[result.reason]
    if (message) await showShellDialog({ message, buttons: ['OK'], floating: true })
  }

  /**
   * The microphones to choose from. A chosen one that is unplugged stays listed: it is heard
   * through again once it is back.
   */
  function listMicrophones(): DesktopMeetingMicrophones {
    const chosen = config.get('meetingMicrophone') ?? null
    const listed =
      chosen && !microphones.some(({ deviceId }) => deviceId === chosen.deviceId)
        ? [...microphones, chosen]
        : microphones
    return { microphones: listed, chosen: chosen?.deviceId ?? null }
  }

  /** Hears the person through this listed microphone from now on; null is this Mac's default. */
  function chooseMicrophone(deviceId: string | null): void {
    const microphone = listMicrophones().microphones.find((each) => each.deviceId === deviceId)
    if (deviceId !== null && !microphone) return
    // Picked again, it is tried again, as one that would not open may now.
    service.switchMicrophone(deviceId)
    if (deviceId === (config.get('meetingMicrophone')?.deviceId ?? null)) return
    config.set('meetingMicrophone', microphone)
    microphonesChanged()
  }

  function microphonesChanged(): void {
    deps.onMenuChanged()
    const choice = listMicrophones()
    for (const page of pages()) page.send('meetings:microphones', choice)
  }

  /** Never offers to record this app's calls again, until it is unmuted. */
  function muteCallPrompt(app: string): void {
    const muted = config.get('meetingCallPromptMuted') ?? []
    if (muted.includes(app)) return
    config.set('meetingCallPromptMuted', [...muted, app])
    deps.onMenuChanged()
  }

  function unmuteCallPrompt(app: string): void {
    const muted = config.get('meetingCallPromptMuted') ?? []
    config.set(
      'meetingCallPromptMuted',
      muted.filter((each) => each !== app)
    )
    deps.onMenuChanged()
  }

  function chooseSpeakerNames(enabled: boolean): void {
    config.set('meetingSpeakerNames', enabled)
    speakerWatch.update()
  }

  /**
   * Names meeting voices after who the meeting app shows speaking, or stops, as settings just saved.
   * Turned on, it has macOS ask for access, unless Sim has it already.
   */
  function setSpeakerNames(enabled: boolean): void {
    speakerWatch.update()
    if (enabled && speakerReader) systemPreferences.isTrustedAccessibilityClient(true)
  }

  function setCallPrompt(on: boolean): void {
    config.set('meetingCallPrompt', on)
    // Stopped first, so that taking the offer down brings no other.
    watchCalendar()
    if (!on) withdrawOffer()
    deps.onMenuChanged()
  }

  function bindShortcuts(): void {
    const allowed = service.access() !== null
    shortcuts.record.bind(allowed ? readMeetingShortcut(config, 'record') : null)
    shortcuts.hide.bind(allowed ? readMeetingShortcut(config, 'hide') : null)
  }

  return {
    ...service,
    start(): void {
      service.start()
      powerMonitor.on('resume', () => calendar.wake())
    },
    openWindow,
    keepRecording,
    /** Sim's icon was put in the menu bar, or taken out of it. */
    trayChanged: showPill,
    bindShortcuts,
    /** As desktop settings shows them; null while this person cannot record. */
    shortcuts(): DesktopPreferences['meetingShortcuts'] | null {
      if (!service.access()) return null
      return {
        record: {
          shortcut: readMeetingShortcut(config, 'record'),
          available: shortcuts.record.isAvailable(),
        },
        hide: {
          shortcut: readMeetingShortcut(config, 'hide'),
          available: shortcuts.hide.isAvailable(),
        },
      }
    },
    /** Beside Sim's icon in the menu bar, for as long as a meeting is being recorded. */
    trayTitle(): string {
      if (!service.isRecording()) return ''
      return service.getRecording()?.phase === 'paused' ? PAUSED_DOT : RED_DOT
    },
    trayItems(): MenuItemConstructorOptions[] {
      const recording = service.getRecording()
      const open = { label: 'Open Meeting', click: openWindow }
      const stop = { label: 'Stop Recording', click: () => void service.stop() }
      if (recording?.phase === 'recording') {
        return [{ label: 'Pause Recording', click: () => service.pause() }, stop, open]
      }
      if (recording?.phase === 'paused') {
        return [{ label: 'Resume Recording', click: () => void resume() }, stop, open]
      }
      if (!service.access()) return []
      const start = { label: 'Record Meeting', click: () => void record() }
      const resumable =
        recording?.resumableUntil && Date.parse(recording.resumableUntil) > Date.now()
      return resumable
        ? [{ label: 'Resume Recording', click: () => void resume() }, start]
        : [start]
    },
    microphones: listMicrophones,
    chooseMicrophone,
    /** As desktop settings shows it; null where Sim cannot read meeting apps, or cannot record. */
    speakerNames(): DesktopPreferences['meetingSpeakerNames'] | null {
      if (!speakerReader || !service.access()) return null
      return {
        enabled: config.get('meetingSpeakerNames') === true,
        allowed: systemPreferences.isTrustedAccessibilityClient(false),
      }
    },
    setSpeakerNames,
    /** The app menu's Meetings submenu, while this person can record. */
    meetingsMenu(): MenuItemConstructorOptions | null {
      if (!service.access()) return null
      const { microphones: listed, chosen } = listMicrophones()
      const muted = config.get('meetingCallPromptMuted') ?? []
      const item = (label: string, deviceId: string | null): MenuItemConstructorOptions => ({
        label,
        type: 'radio',
        checked: deviceId === chosen,
        click: () => chooseMicrophone(deviceId),
      })
      return {
        label: 'Meetings',
        submenu: [
          {
            label: 'Microphone',
            submenu: [
              item('System Default', null),
              ...listed.map(({ deviceId, label }) => item(label, deviceId)),
              ...(microphones.length === 0
                ? [
                    { type: 'separator' as const },
                    { label: 'Other Microphones Appear While Recording', enabled: false },
                  ]
                : []),
            ],
          },
          {
            label: 'Ask to Record Calls and Meetings',
            type: 'checkbox',
            checked: config.get('meetingCallPrompt') !== false,
            click: (menuItem) => setCallPrompt(menuItem.checked),
          },
          ...(muted.length > 0
            ? [
                {
                  label: 'Muted Apps',
                  submenu: muted.map((app) => ({
                    label: `Ask Again in ${app}`,
                    click: () => unmuteCallPrompt(app),
                  })),
                },
              ]
            : []),
        ],
      }
    },
    /** The meeting window's page, for checks that must see every app page before a relaunch. */
    webContents: () => meetingWindow.webContents(),
    end: service.quit,
    /** Lets go of what belongs to the app rather than to a recording, as it quits. */
    quit(): void {
      stopWatchingCalls?.()
      calendar.stop()
      speakerWatch.dispose()
      speakerNamesAsk.dispose()
      summaries.clear()
      for (const shortcut of Object.values(shortcuts)) shortcut.bind(null)
    },
  }
}

export type Meetings = ReturnType<typeof createMeetings>
