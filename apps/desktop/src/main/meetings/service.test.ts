import { mkdir, mkdtemp, readdir, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopMeetingRecording } from '@sim/desktop-bridge'
import type { Session } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', async () => ({
  ...(await import('@/test/electron-mock')),
  powerSaveBlocker: { start: () => 1, stop: () => {}, isStarted: () => true },
}))

/** The recorder's window, heard from through the events it was opened with. */
const page = vi.hoisted(() => ({
  onEvent: (_event: unknown): void => {},
  halt: async (): Promise<void> => {},
  /** Whether each start was told to keep the audio. */
  keptAudio: [] as boolean[],
}))
vi.mock('@/main/meetings/capture-window', () => ({
  createMeetingCapture: (deps: Pick<typeof page, 'onEvent'>) => {
    page.onEvent = deps.onEvent
    return {
      start(_elapsedMs: number, keepAudio: boolean) {
        page.keptAudio.push(keepAudio)
      },
      async pause() {},
      async flush() {},
      halt: () => page.halt(),
      abort() {},
      retry() {},
      switchMicrophone() {},
      updateKeyterms() {},
    }
  },
}))

import { createMeetingService, type MeetingService } from '@/main/meetings/service'

const ORG = { organizationId: 'org-1' }

let userDataPath: string
let userId: string | null
let uploads: { userId: string | null; text: string }[]
let offline: boolean
/** Whether Sim can say who is signed in. */
let sessionReadable: boolean
/** Holds back the answer to who is signed in. */
let sessionGate: Promise<void> | null
let access: unknown
let sessionReads: number
/** Sim refuses everything, as it does once a session is over. */
let sessionOver: boolean
let recording: DesktopMeetingRecording | null
/** As Sim answers: one from before `callNotice` says only `consentReminder`. */
let policy:
  | { consentReminder?: boolean; callNotice?: string; keepsAudio?: boolean }
  | 'forbidden'
  | 'unreadable'
let started: string[]
/** Where each start or resume said the notice was posted. */
let postedIn: unknown[]
/** Where the notice is posted, when it is; and what each post was told of the audio. */
let posting: 'zoom' | 'meet' | 'teams' | undefined
let posts: boolean[]
/** Whether each reminder said the notice could not be posted. */
let toldNotPosted: boolean[]
/** Holds back the answer to a start, and to a post. */
let startGate: Promise<void> | null
let postGate: Promise<void> | null
/** Sim says this person is recording on another Mac, until a start takes over. */
let elsewhere: boolean
/** The consent reminder: how often it was shown, and how the person answers it. */
let reminders: number
let organizations: { id: string; name: string }[]
let named: string | null
/** What each reminder was told of the audio. */
let toldKeepsAudio: boolean[]
let answerConsent: (signal: AbortSignal) => Promise<boolean>
let service: MeetingService

async function simFetch(url: string, init?: RequestInit): Promise<Response> {
  if (new URL(url).pathname.endsWith('/get-session')) {
    const asked = userId
    sessionReads += 1
    await sessionGate
    if (!sessionReadable) throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
    return Response.json(asked ? { user: { id: asked } } : null)
  }
  if (sessionOver) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  if (url.endsWith('/recording-policy')) {
    if (policy === 'unreadable') throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
    if (policy === 'forbidden') return Response.json({ error: 'No' }, { status: 403 })
    return Response.json({ policy })
  }
  if (offline) throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
  const body = JSON.parse(String(init?.body))
  if (url.endsWith('/meetings') && elsewhere && !body.takeover) {
    return Response.json(
      {
        error: 'Recording elsewhere',
        reason: 'recording_elsewhere',
        activeMeeting: {
          id: 'other',
          title: 'Other',
          startedAt: new Date().toISOString(),
          onThisDevice: false,
        },
      },
      { status: 409 }
    )
  }
  if (url.endsWith('/meetings') || url.endsWith('/resume')) {
    started.push(url)
    postedIn.push(body.callNoticePostedIn)
    await startGate
  }
  if (url.endsWith('/segments')) {
    for (const { text } of body.lines) uploads.push({ userId, text })
    return Response.json({
      accepted: body.lines.map(({ seq }: { seq: number }) => seq),
      reused: [],
    })
  }
  return Response.json({
    meeting: {
      id: body.id ?? 'meeting',
      title: 'Standup',
      status: 'recording',
      capture: body.capture ?? 1,
      startedAt: new Date().toISOString(),
    },
    resumable: true,
  })
}

function launch(): void {
  service = createMeetingService({
    userDataPath,
    origin: () => 'https://sim.test',
    appSession: () => ({ fetch: simFetch }) as unknown as Session,
    accountDataAvailable: () => true,
    readOrganizationId: async () => ORG.organizationId,
    readOrganizations: async () => organizations,
    askConsent: (signal, organization, keepsAudio, notPosted) => {
      reminders += 1
      named = organization
      toldKeepsAudio.push(keepsAudio)
      toldNotPosted.push(notPosted)
      return answerConsent(signal)
    },
    postNotice: async (keepsAudio) => {
      posts.push(keepsAudio)
      await postGate
      return posting
    },
    onAccess: (next) => {
      access = next
    },
    onRecording: (next) => {
      recording = next
    },
    onSettled: () => {},
    onTranscript: () => {},
    microphone: () => null,
    onMicrophones: () => {},
    takeSpeakerTurns: () => [],
  })
  service.start()
}

/** Time for whatever is still under way to have happened. */
const aWhile = async () => {
  for (let i = 0; i < 200; i += 1) await files()
}
const files = () => readdir(join(userDataPath, 'meetings')).catch(() => [])
const say = (text: string) =>
  page.onEvent({
    type: 'line',
    line: { track: 'me', kind: 'speech', text, startMs: 0, endMs: 1 },
  })

async function recordOffline(text: string): Promise<void> {
  offline = false
  expect(await service.record(ORG)).toEqual({ ok: true })
  offline = true
  say(text)
  await vi.waitFor(async () => expect((await files()).length).toBeGreaterThan(0))
}

beforeEach(async () => {
  userDataPath = await mkdtemp(join(tmpdir(), 'sim-meeting-service-'))
  userId = 'ada'
  uploads = []
  offline = false
  sessionReadable = true
  sessionGate = null
  access = null
  sessionReads = 0
  sessionOver = false
  recording = null
  policy = { consentReminder: false }
  started = []
  postedIn = []
  posting = undefined
  posts = []
  toldNotPosted = []
  startGate = null
  postGate = null
  elsewhere = false
  reminders = 0
  organizations = []
  named = null
  toldKeepsAudio = []
  page.keptAudio = []
  answerConsent = async () => true
  page.halt = async () => {}
  launch()
})

afterEach(() => service.signOut())

it('never sends one account’s lines as another, and deletes them for it', async () => {
  await recordOffline('from ada')
  userId = 'bob'
  await service.refreshAccount()
  expect(recording).toBeNull()
  say('heard too late')
  offline = false
  await service.refreshAccount()
  expect(await service.record(ORG)).toEqual({ ok: true })
  say('from bob')
  await vi.waitFor(() => expect(uploads).toEqual([{ userId: 'bob', text: 'from bob' }]), 5_000)

  userId = 'ada'
  await service.refreshAccount()
  expect(await service.record(ORG)).toEqual({ ok: true })
  say('from ada again')
  await vi.waitFor(() => expect(uploads).toHaveLength(2), 5_000)
  expect(uploads[1]).toEqual({ userId: 'ada', text: 'from ada again' })
})

it('keeps unsent lines when the session ends, for their owner alone', async () => {
  await recordOffline('from ada')
  userId = null
  await service.sessionEnded()
  expect(recording).toBeNull()
  expect(await files()).toHaveLength(1)
  offline = false
  userId = 'ada'
  await service.refreshAccount()
  await vi.waitFor(() => expect(uploads).toEqual([{ userId: 'ada', text: 'from ada' }]))
})

it('sends nothing while it is still finding out who signed in', async () => {
  expect(await service.record(ORG)).toEqual({ ok: true })
  let answer = () => {}
  sessionGate = new Promise((resolve) => {
    answer = resolve
  })
  userId = 'bob'
  const opening = service.refreshAccount()
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  say('from ada')
  await vi.advanceTimersByTimeAsync(5_000)
  vi.useRealTimers()
  await aWhile()
  expect(uploads).toEqual([])
  answer()
  await opening
  await aWhile()
  expect(uploads).toEqual([])
})

it('deletes every account’s unsent lines at sign-out, even one still being opened', async () => {
  await recordOffline('from ada')
  userId = 'bob'
  await service.refreshAccount()
  await recordOffline('from bob')
  userId = 'ada'
  const opening = service.refreshAccount()
  await service.signOut()
  await opening
  expect(recording).toBeNull()
  await aWhile()
  expect(await files()).toEqual([])
})

it('deletes everything at sign-out though the session had just ended', async () => {
  await recordOffline('from ada')
  for (let i = 0; i < 20; i += 1) say(`line ${i}`)
  await Promise.all([service.sessionEnded(), service.signOut()])
  await aWhile()
  expect(await files()).toEqual([])
})

it('deletes lines a week old while it goes on running', async () => {
  await vi.waitFor(() => expect(access).toEqual(ORG))
  await service.signOut()
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  userId = null
  launch()
  const dir = join(userDataPath, 'meetings')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'left.json'), '{}')
  await aWhile()
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000)
  await utimes(join(dir, 'left.json'), old, old)
  await vi.advanceTimersByTimeAsync(24 * 60 * 60_000)
  vi.useRealTimers()
  await vi.waitFor(async () => expect(await files()).toEqual([]))
})

it('deletes lines nobody came back for in a week, whoever is signed in', async () => {
  await vi.waitFor(() => expect(access).toEqual(ORG))
  const dir = join(userDataPath, 'meetings')
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, 'gone.json'), '{}')
  await writeFile(join(dir, 'recent.json'), '{}')
  const old = new Date(Date.now() - 8 * 24 * 60 * 60_000)
  await utimes(join(dir, 'gone.json'), old, old)
  userId = null
  launch()
  await vi.waitFor(async () => expect(await files()).toEqual(['recent.json']))
})

it('finds out who is signed in once it can, though launched with no network and nothing unsent', async () => {
  await vi.waitFor(() => expect(access).toEqual(ORG))
  await service.signOut()
  sessionReads = 0
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  sessionReadable = false
  launch()
  await vi.waitFor(() => expect(sessionReads).toBeGreaterThan(0))
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  sessionReadable = true
  await vi.advanceTimersByTimeAsync(60_000)
  vi.useRealTimers()
  await vi.waitFor(() => expect(access).toEqual(ORG))
})

it('asks again about a sign-in that comes while it is still hearing of nobody', async () => {
  await vi.waitFor(() => expect(access).toEqual(ORG))
  await service.signOut()
  userId = null
  let answer = () => {}
  sessionGate = new Promise((resolve) => {
    answer = resolve
  })
  const before = service.refreshAccount()
  userId = 'ada'
  const after = service.refreshAccount()
  answer()
  await Promise.all([before, after])
  await vi.waitFor(() => expect(access).toEqual(ORG))
})

it('says why it cannot record once the session has ended', async () => {
  await recordOffline('from ada')
  sessionOver = true
  userId = null
  offline = false
  await vi.waitFor(() => expect(recording?.notice).toBe('signed_out'), 5_000)
  expect(await service.record(ORG)).toEqual({ ok: false, reason: 'signed_out' })
  expect(uploads).toEqual([])

  sessionOver = false
  userId = 'ada'
  await service.refreshAccount()
  await vi.waitFor(() => expect(uploads).toEqual([{ userId: 'ada', text: 'from ada' }]))
})

it('says why it cannot record when nobody is signed in', async () => {
  userId = null
  await service.signOut()
  expect(await service.record(ORG)).toEqual({ ok: false, reason: 'signed_out' })
})

it('offers recording as soon as Meetings is opened in an app Sim told no', async () => {
  await service.signOut()
  policy = 'forbidden'
  launch()
  await aWhile()
  expect(access).toBeNull()
  policy = { consentReminder: false }
  expect(await service.readPolicy(ORG.organizationId)).toEqual({ canRecord: true })
  await vi.waitFor(() => expect(access).toEqual(ORG))
})

describe('quitting', () => {
  it('keeps the last words, and sends them at the next launch', async () => {
    expect(await service.record(ORG)).toEqual({ ok: true })
    offline = true
    page.halt = async () => {
      await new Promise((resolve) => setImmediate(resolve))
      say('goodbye')
    }
    await service.quit()
    expect(service.hasUnfinished()).toBe(true)

    offline = false
    launch()
    await vi.waitFor(() => expect(uploads).toEqual([{ userId: 'ada', text: 'goodbye' }]))
  })

  it('does not wait long for what never ends', async () => {
    expect(await service.record(ORG)).toEqual({ ok: true })
    page.halt = () => new Promise(() => {})
    vi.useFakeTimers()
    const quit = service.quit()
    await vi.advanceTimersByTimeAsync(3_000)
    vi.useRealTimers()
    await quit
  })
})

describe('the consent reminder', () => {
  beforeEach(() => {
    policy = { consentReminder: true }
  })

  it('comes before anything else, and a no leaves no meeting behind', async () => {
    answerConsent = async () => {
      expect(started).toEqual([])
      return false
    }
    expect(await service.record(ORG)).toEqual({ ok: false, reason: 'cancelled' })
    expect(reminders).toBe(1)
    expect(started).toEqual([])
    expect(recording).toBeNull()
  })

  it('says where the meeting will be kept, if that could be more than one place', async () => {
    answerConsent = async () => false
    organizations = [{ id: ORG.organizationId, name: 'Acme' }]
    await service.record(ORG)
    expect(named).toBeNull()
    organizations = [...organizations, { id: 'org-2', name: 'Globex' }]
    await service.record(ORG)
    expect(named).toBe('Acme')
  })

  it('is skipped only when the organization turned it off', async () => {
    policy = 'unreadable'
    expect(await service.record(ORG)).toEqual({ ok: true })
    expect(reminders).toBe(1)
    await service.stop()
    policy = { consentReminder: false }
    expect(await service.record(ORG)).toEqual({ ok: true })
    expect(reminders).toBe(1)
  })

  it('says no audio is kept, and keeps none, unless the organization keeps it', async () => {
    policy = 'unreadable'
    expect(await service.record(ORG)).toEqual({ ok: true })
    await service.stop()
    policy = { consentReminder: true }
    expect(await service.record(ORG)).toEqual({ ok: true })
    await service.stop()
    policy = { consentReminder: true, keepsAudio: true }
    expect(await service.record(ORG)).toEqual({ ok: true })
    expect(toldKeepsAudio).toEqual([false, false, true])
    expect(page.keptAudio).toEqual([false, false, true])
  })

  it('keeps the audio as the organization says, though it reminds nobody', async () => {
    policy = { consentReminder: false, keepsAudio: true }
    expect(await service.record(ORG)).toEqual({ ok: true })
    expect(reminders).toBe(0)
    expect(page.keptAudio).toEqual([true])
  })

  it('is not shown to someone who may not record', async () => {
    policy = 'forbidden'
    expect(await service.record(ORG)).toEqual({ ok: false, reason: 'access_removed' })
    expect(reminders).toBe(0)
  })

  it('is shown once, however often Record is pressed meanwhile', async () => {
    let answer = (_yes: boolean) => {}
    answerConsent = () =>
      new Promise((resolve) => {
        answer = resolve
      })
    const first = service.record(ORG)
    await vi.waitFor(() => expect(reminders).toBe(1))
    expect(await service.record(ORG)).toEqual({ ok: false, reason: 'already_recording' })
    answer(true)
    expect(await first).toEqual({ ok: true })
    expect(reminders).toBe(1)
    expect(started).toHaveLength(1)
  })

  it('goes away with the account, and starts nothing', async () => {
    answerConsent = (signal) =>
      new Promise((resolve) => signal.addEventListener('abort', () => resolve(true)))
    const pending = service.record(ORG)
    await vi.waitFor(() => expect(reminders).toBe(1))
    await service.signOut()
    expect(await pending).toEqual({ ok: false, reason: 'cancelled' })
    expect(started).toEqual([])
  })

  it('comes again after a stop, but not after a pause', async () => {
    expect(await service.record(ORG)).toEqual({ ok: true })
    service.pause()
    expect(await service.resume()).toEqual({ ok: true })
    expect(reminders).toBe(1)

    await service.stop()
    await vi.waitFor(() => expect(recording?.resumableUntil).not.toBeNull())
    answerConsent = async () => false
    expect(await service.resume()).toEqual({ ok: false, reason: 'cancelled' })
    expect(reminders).toBe(2)
    expect(started).toHaveLength(1)
    expect(recording?.phase).toBe('stopped')
  })
})

describe('the notice the organization has posted in the call', () => {
  beforeEach(() => {
    policy = { callNotice: 'post', consentReminder: true }
  })

  it('stands in for the reminder once posted, telling of the audio, and the meeting says where', async () => {
    posting = 'zoom'
    policy = { callNotice: 'post', consentReminder: true, keepsAudio: true }
    expect(await service.record(ORG)).toEqual({ ok: true })
    expect(posts).toEqual([true])
    expect(page.keptAudio).toEqual([true])
    expect(reminders).toBe(0)
    expect(postedIn).toEqual(['zoom'])
  })

  it('leaves the person to tell the others when it could not be posted, and a no records nothing', async () => {
    answerConsent = async () => false
    expect(await service.record(ORG)).toEqual({ ok: false, reason: 'cancelled' })
    expect(toldNotPosted).toEqual([true])
    expect(started).toEqual([])

    answerConsent = async () => true
    expect(await service.record(ORG)).toEqual({ ok: true })
    expect(postedIn).toEqual([undefined])
  })

  it('is posted only where the organization asks for it', async () => {
    posting = 'teams'
    policy = { callNotice: 'remind', consentReminder: true }
    expect(await service.record(ORG)).toEqual({ ok: true })
    await service.stop()
    policy = { callNotice: 'off', consentReminder: false }
    expect(await service.record(ORG)).toEqual({ ok: true })
    await service.stop()
    policy = 'unreadable'
    expect(await service.record(ORG)).toEqual({ ok: true })
    expect(posts).toEqual([])
    expect(toldNotPosted).toEqual([false, false])
  })

  it('is posted again for a start that follows one that failed, never taken as already told', async () => {
    posting = 'zoom'
    offline = true
    expect(await service.record(ORG)).not.toEqual({ ok: true })
    offline = false
    expect(await service.record(ORG)).toEqual({ ok: true })
    expect(posts).toHaveLength(2)
  })

  it('is posted once, however often Record is pressed while the start is under way', async () => {
    posting = 'zoom'
    let answer = () => {}
    startGate = new Promise((resolve) => {
      answer = resolve
    })
    const first = service.record(ORG)
    await vi.waitFor(() => expect(started).toHaveLength(1))
    expect(await service.record(ORG)).toEqual({ ok: false, reason: 'already_recording' })
    answer()
    expect(await first).toEqual({ ok: true })
    expect(posts).toHaveLength(1)
  })

  it('is posted again for the takeover of a recording on another Mac, as the call may have changed', async () => {
    posting = 'zoom'
    elsewhere = true
    expect(await service.record(ORG)).toMatchObject({ reason: 'recording_elsewhere' })
    posting = 'meet'
    expect(await service.record({ ...ORG, takeover: true })).toEqual({ ok: true })
    expect(posts).toHaveLength(2)
    expect(postedIn).toEqual(['meet'])
  })

  it('asks and starts nothing for someone signed out while it was being posted', async () => {
    let posted = () => {}
    postGate = new Promise((resolve) => {
      posted = resolve
    })
    const pending = service.record(ORG)
    await vi.waitFor(() => expect(posts).toHaveLength(1))
    await service.signOut()
    posted()
    expect(await pending).toEqual({ ok: false, reason: 'cancelled' })
    expect(reminders).toBe(0)
    expect(started).toEqual([])
  })

  it('is posted again when a stopped meeting is resumed later, and kept with it', async () => {
    posting = 'zoom'
    expect(await service.record(ORG)).toEqual({ ok: true })
    await service.stop()
    await vi.waitFor(() => expect(recording?.resumableUntil).not.toBeNull())
    expect(await service.resume()).toEqual({ ok: true })
    expect(posts).toHaveLength(2)
    expect(postedIn).toEqual(['zoom', 'zoom'])
  })
})
