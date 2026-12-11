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
}))
vi.mock('@/main/meetings/capture-window', () => ({
  createMeetingCapture: (deps: Pick<typeof page, 'onEvent'>) => {
    page.onEvent = deps.onEvent
    return {
      start() {},
      async pause() {},
      async flush() {},
      halt: () => page.halt(),
      abort() {},
      retry() {},
    }
  },
}))

import { createMeetingService, type MeetingService } from '@/main/meetings/service'

const ORG = { organizationId: 'org-1' }

let userDataPath: string
let userId: string | null
let uploads: { userId: string | null; text: string }[]
let offline: boolean
let recording: DesktopMeetingRecording | null
let policy: { consentReminder: boolean } | 'forbidden' | 'unreadable'
let started: string[]
/** The consent reminder: how often it was shown, and how the person answers it. */
let reminders: number
let organizations: { id: string; name: string }[]
let named: string | null
let answerConsent: (signal: AbortSignal) => Promise<boolean>
let service: MeetingService

async function simFetch(url: string, init?: RequestInit): Promise<Response> {
  if (url.endsWith('/get-session')) {
    return Response.json(userId ? { user: { id: userId } } : null)
  }
  if (url.endsWith('/recording-policy')) {
    if (policy === 'unreadable') throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
    if (policy === 'forbidden') return Response.json({ error: 'No' }, { status: 403 })
    return Response.json({ policy })
  }
  if (offline) throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
  const body = JSON.parse(String(init?.body))
  if (url.endsWith('/meetings') || url.endsWith('/resume')) started.push(url)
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
    askConsent: (signal, organization) => {
      reminders += 1
      named = organization
      return answerConsent(signal)
    },
    onAccess: () => {},
    onRecording: (next) => {
      recording = next
    },
    onTranscript: () => {},
  })
  service.start()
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
  recording = null
  policy = { consentReminder: false }
  started = []
  reminders = 0
  organizations = []
  named = null
  answerConsent = async () => true
  page.halt = async () => {}
  launch()
})

afterEach(() => service.signOut())

it('never sends one account’s lines as another, and keeps them for their owner', async () => {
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
  await vi.waitFor(() => expect(uploads).toContainEqual({ userId: 'ada', text: 'from ada' }))
  expect(uploads).toHaveLength(2)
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
  // Time for any write still under way to have put a file back.
  for (let i = 0; i < 50; i += 1) await new Promise((resolve) => setImmediate(resolve))
  expect(await files()).toEqual([])
})

it('deletes lines nobody came back for in a week, whoever is signed in', async () => {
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

it('says why it cannot record when nobody is signed in', async () => {
  userId = null
  await service.signOut()
  expect(await service.record(ORG)).toEqual({ ok: false, reason: 'signed_out' })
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
