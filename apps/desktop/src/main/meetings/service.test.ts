import { mkdir, mkdtemp, readdir, utimes, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { DesktopMeetingRecording } from '@sim/desktop-bridge'
import { sleep } from '@sim/utils/helpers'
import type { Session } from 'electron'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

vi.mock('electron', async () => ({
  ...(await import('@/test/electron-mock')),
  powerSaveBlocker: { start: () => 1, stop: () => {}, isStarted: () => true },
}))

/** The recorder's window, heard from through the events it was opened with. */
const page = vi.hoisted(() => ({ onEvent: (_event: unknown): void => {} }))
vi.mock('@/main/meetings/capture-window', () => ({
  createMeetingCapture: (deps: typeof page) => {
    page.onEvent = deps.onEvent
    return { start() {}, sync() {}, async halt() {}, abort() {}, retry() {} }
  },
}))

import { createMeetingService, type MeetingService } from '@/main/meetings/service'

const ORG = { organizationId: 'org-1' }

let userDataPath: string
let userId: string | null
let uploads: { userId: string | null; text: string }[]
let offline: boolean
let recording: DesktopMeetingRecording | null
let service: MeetingService

async function simFetch(url: string, init?: RequestInit): Promise<Response> {
  if (url.endsWith('/get-session')) {
    return Response.json(userId ? { user: { id: userId } } : null)
  }
  if (offline) throw new TypeError('net::ERR_INTERNET_DISCONNECTED')
  const body = JSON.parse(String(init?.body))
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
      capture: 1,
      startedAt: new Date().toISOString(),
    },
  })
}

function launch(): void {
  service = createMeetingService({
    userDataPath,
    origin: () => 'https://sim.test',
    appSession: () => ({ fetch: simFetch }) as unknown as Session,
    accountDataAvailable: () => true,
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
  // Long enough for any write still under way to have put a file back.
  await sleep(100)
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
