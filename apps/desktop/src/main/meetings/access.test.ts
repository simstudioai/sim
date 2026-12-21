import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { AccessWatch, type MeetingAccess } from '@/main/meetings/access'
import { MeetingRequestError, type RecordingPolicy } from '@/main/meetings/client'

const ORG = 'org-1'

let organizationId: string | null
let answer: () => Promise<RecordingPolicy>
let changes: (MeetingAccess | null)[]
let access: AccessWatch
let recording: boolean
let asked: number
/** What the organization was read with, each time. */
let given: (string | null | undefined)[]

const refuse = () => Promise.reject(new MeetingRequestError('forbidden', 'No'))
const unreachable = () => Promise.reject(new MeetingRequestError('unreachable', 'Offline'))

beforeEach(() => {
  vi.useFakeTimers()
  organizationId = ORG
  answer = async () => ({ consentReminder: true, keepsAudio: false })
  changes = []
  recording = false
  asked = 0
  given = []
  access = new AccessWatch({
    readOrganizationId: async (sessionOrganizationId) => {
      given.push(sessionOrganizationId)
      return organizationId
    },
    client: {
      readRecordingPolicy: () => {
        asked += 1
        return answer()
      },
    },
    isRecording: () => recording,
    onChange: (next) => changes.push(next),
  })
})

afterEach(() => {
  access.clear()
  vi.useRealTimers()
})

it('shows nothing until Sim says yes', async () => {
  answer = unreachable
  await access.check()
  answer = refuse
  await access.check()
  expect(changes).toEqual([])

  answer = async () => ({ consentReminder: false, keepsAudio: false })
  await vi.advanceTimersByTimeAsync(60 * 60_000)
  expect(changes).toEqual([{ organizationId: ORG }])
})

it('takes it away when Sim says no, but not when Sim cannot be reached', async () => {
  await access.check()
  answer = unreachable
  await access.check()
  organizationId = null
  await access.check()
  expect(access.current).toEqual({ organizationId: ORG })

  organizationId = ORG
  answer = refuse
  await access.check()
  expect(access.current).toBeNull()
})

it('does not carry one organization’s yes over to another', async () => {
  await access.check()
  organizationId = 'org-2'
  answer = unreachable
  await access.check()
  expect(access.current).toBeNull()
})

it('takes nothing away while a meeting is being recorded, until the person signs out', async () => {
  await access.check()
  recording = true
  answer = refuse
  await access.check()
  expect(access.current).toEqual({ organizationId: ORG })

  recording = false
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(access.current).toBeNull()

  answer = async () => ({ consentReminder: true, keepsAudio: false })
  await access.check()
  recording = true
  access.clear()
  expect(access.current).toBeNull()
})

it('ignores an answer that comes after signing out', async () => {
  let allow = (_policy: RecordingPolicy) => {}
  answer = () =>
    new Promise((resolve) => {
      allow = resolve
    })
  const pending = access.check()
  await vi.advanceTimersByTimeAsync(0)
  access.clear()
  allow({ consentReminder: true, keepsAudio: false })
  await pending
  expect(changes).toEqual([])
})

it('asks every few minutes while the answer is yes, and seldom once it is no', async () => {
  await access.check()
  await vi.advanceTimersByTimeAsync(15 * 60_000)
  expect(asked).toBe(4)

  answer = refuse
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(asked).toBe(5)
  await vi.advanceTimersByTimeAsync(55 * 60_000)
  expect(asked).toBe(5)
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(asked).toBe(6)
})

it('reads the organization afresh but for the session read just before', async () => {
  await access.check('org-from-session')
  await vi.advanceTimersByTimeAsync(5 * 60_000)
  expect(given).toEqual(['org-from-session', undefined])
})
