/**
 * What an organization's admins decide about meetings, against real PostgreSQL: who may record,
 * how long transcripts stay readable, and what is offered where meeting notes are off.
 */
import type { AdminPrincipal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { meeting, type MeetingSettings, organization, permissionGroup } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { eq, sql } from 'drizzle-orm'
import { NextRequest } from 'next/server'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.hoisted(() => vi.stubEnv('ELEVENLABS_API_KEY', 'fixture'))
const state = vi.hoisted(() => ({
  userId: '',
  meetings: true,
  /** Whether the organization may have the notice posted in the call's chat. */
  callNotice: false,
  /** The flag document has never been read. */
  flagsUnread: false,
  hosted: false,
}))
vi.mock('@/lib/core/config/env-flags', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/config/env-flags')>()),
  get isBillingEnabled() {
    return state.hosted
  },
  get isHosted() {
    return state.hosted
  },
}))
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  getSession: async () => ({ user: { id: state.userId }, session: { id: 'session-fixture' } }),
}))
/** Stopping starts a summary, which has a suite of its own. */
vi.mock('@/lib/meetings/summary/start', () => ({ startSummary: vi.fn() }))
vi.mock('@/lib/core/config/feature-flags', async (importOriginal) => {
  const original = await importOriginal<typeof import('@/lib/core/config/feature-flags')>()
  const isFeatureEnabled: typeof original.isFeatureEnabled = async (flag, context) => {
    if (flag === 'meetings') return state.meetings
    if (flag === 'meeting-call-notice') return state.callNotice
    return original.isFeatureEnabled(flag, context)
  }
  const isFeatureKnownEnabled: typeof original.isFeatureKnownEnabled = async (flag, context) =>
    flag === 'meetings' && state.flagsUnread ? null : isFeatureEnabled(flag, context)
  return { ...original, isFeatureEnabled, isFeatureKnownEnabled }
})

import { discoverAccessRequests } from '@/lib/access-requests/application/requests'
import { updateAdminOrganizationDataRetention } from '@/lib/admin/organizations/settings'
import {
  appendMeetingLines,
  getMeeting,
  readMeetingTranscript,
  resumeMeeting,
  startMeeting,
  stopMeeting,
} from '@/lib/meetings/application/use-cases'
import {
  addMember,
  addOrganization,
  as,
  HOUR_MS,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import {
  listPermissionGroups,
  updatePermissionGroup,
} from '@/lib/permission-groups/application/use-cases'
import {
  GET as readRetention,
  PUT as saveRetention,
} from '@/app/api/organizations/[id]/data-retention/route'
import {
  GET as readSettings,
  PATCH as patchSettings,
} from '@/app/api/organizations/[id]/meeting-settings/route'
import { POST as heartbeatRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/heartbeat/route'
import { POST as resumeRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/resume/route'
import { POST as segmentsRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/segments/route'
import { POST as speechRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/speech-session/route'
import { POST as stopRoute } from '@/app/api/organizations/[id]/meetings/[meetingId]/stop/route'
import { GET as readRecordingPolicy } from '@/app/api/organizations/[id]/meetings/recording-policy/route'
import { GET as listRoute, POST as startRoute } from '@/app/api/organizations/[id]/meetings/route'

const platformAdmin: AdminPrincipal = {
  kind: 'admin',
  access: 'write',
  credential: { kind: 'environment', humanEmail: 'operator@sim.test' },
}
const MAC = generateId()

let organizationId: string
let admin: string
let recorder: string

type Handler = (
  request: NextRequest,
  context: { params: Promise<{ id: string; meetingId: string }> }
) => Promise<Response>

/** Calls a route as a signed-in person. Each ignores the params it does not declare. */
async function call(
  handler: unknown,
  userId: string,
  {
    method = 'GET',
    body,
    meetingId = '',
  }: { method?: string; body?: unknown; meetingId?: string } = {}
) {
  state.userId = userId
  const response = await (handler as Handler)(
    new NextRequest('http://localhost:3000/api/organizations', {
      method,
      ...(body === undefined
        ? {}
        : { body: JSON.stringify(body), headers: { 'content-type': 'application/json' } }),
    }),
    { params: Promise.resolve({ id: organizationId, meetingId }) }
  )
  return { status: response.status, body: await response.json() }
}

const patch = (body: unknown, userId = admin) =>
  call(patchSettings, userId, { method: 'PATCH', body })
const retain = (body: unknown, userId = admin) =>
  call(saveRetention, userId, { method: 'PUT', body })

async function stored() {
  const [row] = await db.select().from(organization).where(eq(organization.id, organizationId))
  return row
}

function start() {
  return startMeeting.execute({
    principal: as(recorder),
    input: {
      organizationId,
      id: generateId(),
      timeZone: 'America/Los_Angeles',
      deviceId: MAC,
      takeover: false,
    },
  })
}
const line = {
  seq: 1,
  capture: 1,
  kind: 'speech' as const,
  track: 'me' as const,
  text: 'hello',
  startMs: 0,
  endMs: 500,
}

async function finished(hoursAgo: number): Promise<string> {
  const { id } = await start()
  const input = { organizationId, meetingId: id }
  await appendMeetingLines.execute({ principal: as(recorder), input: { ...input, lines: [line] } })
  await stopMeeting.execute({ principal: as(recorder), input: { ...input, capture: 1 } })
  await db
    .update(meeting)
    .set({ startedAt: new Date(Date.now() - hoursAgo * HOUR_MS) })
    .where(eq(meeting.id, id))
  return id
}

async function withholdRecording(disableMeetingRecording: boolean) {
  await db
    .update(permissionGroup)
    .set({ config: { disableMeetingRecording } })
    .where(eq(permissionGroup.organizationId, organizationId))
}

beforeEach(async () => {
  state.meetings = true
  state.callNotice = false
  state.flagsUnread = false
  state.hosted = false
  organizationId = await addOrganization()
  admin = await addMember(organizationId, 'owner')
  recorder = await addMember(organizationId)
  await db.insert(permissionGroup).values({
    id: generateId(),
    organizationId,
    name: 'Everyone',
    createdBy: admin,
    isDefault: true,
    config: {},
  })
})

afterEach(removeFixtures)

describe('withholding recording', () => {
  const refusal = { status: 403, body: { error: expect.stringContaining('Recording a meeting') } }

  it('stops uploads and heartbeats at once, with a reason, but never Stop', async () => {
    const { id: meetingId } = await start()
    await withholdRecording(true)

    expect(
      await call(segmentsRoute, recorder, { method: 'POST', body: { lines: [line] }, meetingId })
    ).toMatchObject(refusal)
    expect(
      await call(heartbeatRoute, recorder, {
        method: 'POST',
        body: { capture: 1, status: 'recording' },
        meetingId,
      })
    ).toMatchObject(refusal)
    expect(
      await call(stopRoute, recorder, { method: 'POST', body: { capture: 1 }, meetingId })
    ).toMatchObject({ status: 200, body: { meeting: { status: 'processing' } } })
  })

  it('refuses a new recording and a resume, and leaves earlier meetings readable', async () => {
    const { id: meetingId } = await start()
    const input = { organizationId, meetingId }
    await stopMeeting.execute({ principal: as(recorder), input: { ...input, capture: 1 } })
    await withholdRecording(true)

    const withheld = { capability: 'meetings.record' }
    await expect(start()).rejects.toMatchObject(withheld)
    await expect(
      resumeMeeting.execute({
        principal: as(recorder),
        input: { ...input, capture: 2, deviceId: MAC },
      })
    ).rejects.toMatchObject(withheld)
    expect(await call(readRecordingPolicy, recorder)).toMatchObject(refusal)
    await expect(getMeeting.execute({ principal: as(recorder), input })).resolves.toMatchObject({
      id: meetingId,
    })
  })

  it('allows recording again once it is given back', async () => {
    await withholdRecording(true)
    await expect(start()).rejects.toMatchObject({ capability: 'meetings.record' })
    await withholdRecording(false)
    await expect(start()).resolves.toMatchObject({ status: 'recording' })
  })
})

describe('where meeting notes are off', () => {
  const groups = () =>
    listPermissionGroups.execute({ principal: as(admin), input: { organizationId } })
  const requestable = async () =>
    JSON.stringify(
      await discoverAccessRequests.execute({
        principal: as(recorder),
        input: {
          kind: 'organization',
          organizationId,
          targetKind: 'feature',
          limit: 50,
          offset: 0,
        },
      })
    )

  it('offers the recording switch and the access request only where they are on', async () => {
    await withholdRecording(true)
    expect((await groups()).unavailableFeatures).toEqual([])
    expect(await requestable()).toContain('disableMeetingRecording')

    state.meetings = false
    expect((await groups()).unavailableFeatures).toEqual(['disableMeetingRecording'])
    expect(await requestable()).not.toContain('disableMeetingRecording')
  })

  it('keeps a withheld switch through an unrelated save', async () => {
    await withholdRecording(true)
    state.meetings = false
    const [group] = (await groups()).data
    await updatePermissionGroup.execute({
      principal: as(admin),
      input: {
        organizationId,
        groupId: group.id,
        changes: { config: { ...group.config, hideTablesTab: true } },
      },
    })
    expect((await groups()).data[0].config).toMatchObject({
      disableMeetingRecording: true,
      hideTablesTab: true,
    })
  })

  it('neither shows nor accepts transcript retention, and keeps what is stored', async () => {
    await retain({ meetingTranscriptRetentionHours: 48 })
    state.meetings = false

    const { body } = await call(readRetention, admin)
    expect(JSON.stringify(body)).not.toContain('meetingTranscriptRetentionHours')
    for (const change of [
      { meetingTranscriptRetentionHours: null },
      { deletedMeetingRetentionHours: 24 },
    ]) {
      const refused = await retain(change)
      expect(refused.status).toBe(400)
      expect(JSON.stringify(refused.body)).not.toMatch(/meeting/i)
      await expect(
        updateAdminOrganizationDataRetention.execute({
          principal: platformAdmin,
          input: { organizationId, settings: change },
        })
      ).rejects.toMatchObject({ code: 'validation' })
    }
    expect(await retain({ logRetentionHours: 720 })).toMatchObject({ status: 200 })
    expect((await stored()).dataRetentionSettings).toMatchObject({
      meetingTranscriptRetentionHours: 48,
      logRetentionHours: 720,
    })
  })

  it('has a recording under way wait, rather than lose what was said, and lets it stop', async () => {
    const { id: meetingId } = await start()
    const post = (handler: unknown, body: unknown) =>
      call(handler, recorder, { method: 'POST', meetingId, body })
    const requests = [
      [heartbeatRoute, { capture: 1, status: 'paused' }],
      [segmentsRoute, { lines: [line] }],
      [speechRoute, { capture: 1, track: 'me' }],
      [resumeRoute, { capture: 2, deviceId: MAC }],
    ] as const
    state.meetings = false
    for (const [handler, body] of requests) {
      expect(await post(handler, body)).toMatchObject({
        status: 503,
        body: { error: 'Not available right now' },
      })
    }
    state.meetings = true
    expect(await post(segmentsRoute, { lines: [line] })).toMatchObject({ body: { accepted: [1] } })
    state.meetings = false
    expect(await post(stopRoute, { capture: 1 })).toMatchObject({ status: 200 })
  })

  it('answers as if there were no such thing', async () => {
    state.meetings = false
    const answers = [
      await call(readSettings, admin),
      await patch({ transcriptSharing: false }),
      await call(listRoute, recorder),
      await call(startRoute, recorder, {
        method: 'POST',
        body: { id: generateId(), timeZone: 'UTC', deviceId: MAC },
      }),
    ]
    for (const { status, body } of answers) {
      expect(status).toBe(404)
      expect(JSON.stringify(body)).not.toMatch(/meeting/i)
    }
    expect((await stored()).meetingSettings).toBeNull()
  })
})

it('keeps reading a meeting apart from changing things', async () => {
  const saves = await Promise.all(Array.from({ length: 61 }, () => patch({ callNotice: 'off' })))
  expect(saves.filter(({ status }) => status === 429)).toHaveLength(1)
  /** Two tabs open on a three-hour meeting, for a minute. */
  const reads = await Promise.all(Array.from({ length: 70 }, () => call(listRoute, admin)))
  expect(new Set(reads.map(({ status }) => status))).toEqual(new Set([200]))
})

describe('how long deleted meetings can be restored', () => {
  const shown = async () => (await call(readRetention, admin)).body.data.configured
  it('shows thirty days until it is chosen, and Forever only when that is', async () => {
    expect((await shown()).deletedMeetingRetentionHours).toBe(30 * 24)
    await retain({ softDeleteRetentionHours: null })
    expect((await shown()).deletedMeetingRetentionHours).toBe(30 * 24)
    await retain({ deletedMeetingRetentionHours: null })
    expect((await shown()).deletedMeetingRetentionHours).toBeNull()
  })
})

it('shows the meeting periods that hold once the plan that set them has ended', async () => {
  const periods = { meetingTranscriptRetentionHours: 48, deletedMeetingRetentionHours: null }
  await retain({ ...periods, logRetentionHours: 720 })
  state.hosted = true
  const { isEnterprise, effective, defaults } = (await call(readRetention, admin)).body.data
  expect(isEnterprise).toBe(false)
  expect(effective).toEqual({ ...defaults, ...periods })
})

describe('transcript retention', () => {
  it('refuses less than 24 hours', async () => {
    expect(await retain({ meetingTranscriptRetentionHours: 23 })).toMatchObject({ status: 400 })
    expect((await stored()).dataRetentionSettings).toBeNull()
    expect(await retain({ meetingTranscriptRetentionHours: 24 })).toMatchObject({ status: 200 })
  })

  it('makes an older transcript unreadable the moment it is shortened', async () => {
    const meetingId = await finished(50)
    const input = { organizationId, meetingId }
    await retain({ meetingTranscriptRetentionHours: 72 })
    const transcript = () => readMeetingTranscript.execute({ principal: as(recorder), input })
    await expect(transcript()).resolves.toMatchObject({
      lines: [expect.objectContaining({ text: 'hello' })],
    })

    await retain({ meetingTranscriptRetentionHours: 48 })
    await expect(transcript()).rejects.toMatchObject({ code: 'forbidden' })
    await expect(getMeeting.execute({ principal: as(recorder), input })).resolves.toMatchObject({
      transcriptUnavailable: 'retention',
    })
  })
})

describe('meeting settings', () => {
  it('are for admins only; members read just what their recorder needs', async () => {
    expect((await call(readSettings, recorder)).status).toBe(403)
    expect((await patch({ callNotice: 'off' }, recorder)).status).toBe(403)
    expect((await retain({ meetingTranscriptRetentionHours: 24 }, recorder)).status).toBe(403)
    expect(await stored()).toMatchObject({ meetingSettings: null, dataRetentionSettings: null })

    await patch({ callNotice: 'off' })
    expect(await call(readRecordingPolicy, recorder)).toEqual({
      status: 200,
      // This deployment stores files locally, which ElevenLabs cannot read, so no audio is kept.
      body: { policy: { callNotice: 'off', consentReminder: false, keepsAudio: false } },
    })
  })

  it('tell a recorder that meeting notes are off only when that is known', async () => {
    state.meetings = false
    expect((await call(readRecordingPolicy, recorder)).status).toBe(404)
    state.flagsUnread = true
    expect((await call(readRecordingPolicy, recorder)).status).toBe(503)
  })

  it('change one at a time, the other keeping its value or default', async () => {
    expect((await patch({ callNotice: 'off' })).body).toEqual({
      settings: {
        transcriptSharing: true,
        callNotice: 'off',
        consentReminder: false,
        transcriptRefinement: true,
      },
      canPostNotice: false,
    })
    expect((await stored()).meetingSettings).toEqual({ callNotice: 'off', consentReminder: false })
    expect((await patch({ transcriptRefinement: false })).body).toEqual({
      settings: {
        transcriptSharing: true,
        callNotice: 'off',
        consentReminder: false,
        transcriptRefinement: false,
      },
      canPostNotice: false,
    })
    expect((await patch({})).status).toBe(400)
  })

  it('are left as they were when saving one cannot make sense of another', async () => {
    const meetingSettings = { transcriptSharing: 'sometimes' }
    await db
      .update(organization)
      .set({ meetingSettings: sql`${JSON.stringify(meetingSettings)}::jsonb` })
      .where(eq(organization.id, organizationId))
    expect((await patch({ callNotice: 'off' })).status).toBe(500)
    expect((await stored()).meetingSettings).toEqual(meetingSettings)
  })

  it('both survive being saved at once by different people', async () => {
    for (const value of [false, true, false, true, false]) {
      const callNotice = value ? 'remind' : 'off'
      await Promise.all([patch({ transcriptSharing: value }), patch({ callNotice })])
      expect((await stored()).meetingSettings).toEqual({
        transcriptSharing: value,
        callNotice,
        consentReminder: value,
      })
    }
  })

  it('read a reminder saved before there was a choice of notice as that choice', async () => {
    const policy = async () => (await call(readRecordingPolicy, recorder)).body.policy
    const shown = async () => (await call(readSettings, admin)).body.settings.callNotice
    expect(await policy()).toEqual({
      callNotice: 'remind',
      consentReminder: true,
      keepsAudio: false,
    })
    for (const [consentReminder, callNotice] of [
      [false, 'off'],
      [true, 'remind'],
    ] as const) {
      await db
        .update(organization)
        .set({ meetingSettings: { consentReminder } })
        .where(eq(organization.id, organizationId))
      expect(await shown()).toBe(callNotice)
      expect(await policy()).toEqual({ callNotice, consentReminder, keepsAudio: false })
    }
  })

  it('go on working for a page opened before there was a choice of notice', async () => {
    expect((await patch({ consentReminder: false })).body.settings).toMatchObject({
      callNotice: 'off',
      consentReminder: false,
    })
    expect((await stored()).meetingSettings).toEqual({ callNotice: 'off', consentReminder: false })
    expect((await patch({ consentReminder: true })).body.settings).toMatchObject({
      callNotice: 'remind',
      consentReminder: true,
    })
    expect(
      (await patch({ consentReminder: false, callNotice: 'remind' })).body.settings
    ).toMatchObject({ callNotice: 'remind', consentReminder: true })
  })

  it('follow a reminder turned off or on by a Sim from before the choice, once back', async () => {
    const shown = async () => (await call(readSettings, admin)).body.settings.callNotice
    const save = (meetingSettings: MeetingSettings) =>
      db.update(organization).set({ meetingSettings }).where(eq(organization.id, organizationId))
    await save({ callNotice: 'remind', consentReminder: false })
    expect(await shown()).toBe('off')
    expect((await call(readRecordingPolicy, recorder)).body.policy).toMatchObject({
      callNotice: 'off',
      consentReminder: false,
    })
    await save({ callNotice: 'off', consentReminder: true })
    expect(await shown()).toBe('remind')
    state.callNotice = true
    await save({ callNotice: 'post', consentReminder: false })
    expect(await shown()).toBe('off')
    await save({ callNotice: 'post', consentReminder: true })
    expect(await shown()).toBe('post')
  })

  it('offer posting the notice only where it may be chosen, and remind where it no longer may', async () => {
    expect(await patch({ callNotice: 'post' })).toMatchObject({ status: 400 })
    expect((await stored()).meetingSettings).toBeNull()
    expect((await call(readSettings, admin)).body.canPostNotice).toBe(false)

    state.callNotice = true
    expect((await patch({ callNotice: 'post' })).body).toMatchObject({
      settings: { callNotice: 'post' },
      canPostNotice: true,
    })
    // A recorder from before the choice reads only the reminder, so it still reminds.
    expect((await stored()).meetingSettings).toEqual({ callNotice: 'post', consentReminder: true })
    expect((await call(readRecordingPolicy, recorder)).body.policy).toMatchObject({
      callNotice: 'post',
      consentReminder: true,
    })

    state.callNotice = false
    expect((await call(readSettings, admin)).body).toMatchObject({
      settings: { callNotice: 'remind' },
      canPostNotice: false,
    })
    expect((await call(readRecordingPolicy, recorder)).body.policy).toMatchObject({
      callNotice: 'remind',
      consentReminder: true,
    })
  })
})

describe('the notice a recorder posted in the call', () => {
  const post = (handler: unknown, meetingId: string, body: unknown) =>
    call(handler, recorder, { method: 'POST', body, meetingId })
  const recorded = async (meetingId: string) =>
    (
      await getMeeting.execute({
        principal: as(recorder),
        input: { organizationId, meetingId },
      })
    ).callNotice

  it('is kept with the meeting where it was first posted', async () => {
    const meetingId = generateId()
    const started = await call(startRoute, recorder, {
      method: 'POST',
      body: { id: meetingId, timeZone: 'UTC', deviceId: MAC, callNoticePostedIn: 'zoom' },
    })
    expect(started.status).toBe(200)
    expect(await recorded(meetingId)).toEqual({ postedIn: 'zoom', postedAt: expect.any(Date) })

    expect(await post(stopRoute, meetingId, { capture: 1 })).toMatchObject({ status: 200 })
    expect(
      await post(resumeRoute, meetingId, { capture: 2, deviceId: MAC, callNoticePostedIn: 'meet' })
    ).toMatchObject({ status: 200 })
    expect(await recorded(meetingId)).toMatchObject({ postedIn: 'zoom' })
  })

  it('is recorded when first posted on a resume', async () => {
    const { id: meetingId } = await start()
    expect(await recorded(meetingId)).toBeNull()
    await post(stopRoute, meetingId, { capture: 1 })
    await post(resumeRoute, meetingId, { capture: 2, deviceId: MAC, callNoticePostedIn: 'teams' })
    expect(await recorded(meetingId)).toMatchObject({ postedIn: 'teams' })
  })
})
