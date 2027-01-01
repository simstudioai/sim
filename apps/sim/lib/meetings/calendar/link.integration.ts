/**
 * Linking meetings to calendar events against real PostgreSQL, with Google and Microsoft answering
 * as their documentation says: whose calendar is read, what of it is offered, stored and shown to
 * whom, what names the meeting, and what is said when a calendar cannot be read.
 */
import { db } from '@sim/db'
import {
  auditLog,
  credential,
  credentialGroup,
  credentialGroupEnrollment,
  type meeting,
  meetingAttendee,
  meetingShare,
  organization,
  organizationSearchIntegration,
  permissionGroup,
} from '@sim/db/schema'
import { createDeferred } from '@sim/testing/helpers/deferred'
import { jsonResponse } from '@sim/testing/helpers/http'
import { generateId } from '@sim/utils/id'
import { and, eq } from 'drizzle-orm'
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { linkMeetingCalendarEventContract } from '@/lib/api/contracts/meeting-calendar'
import { startMeetingContract } from '@/lib/api/contracts/meetings'
import { presentMeeting } from '@/lib/api/server/meeting-routes'
import { getCredentialGroupProviderAdapter } from '@/lib/credential-groups/provider-registry'
import { encryptManagedOAuthTokenSet } from '@/lib/credentials/managed-oauth'
import { defaultLiveSearchPolicy } from '@/lib/knowledge/live/policy-schema'
import { loadMeetingReader } from '@/lib/meetings/access'
import {
  linkMeetingCalendarEvent,
  listMeetingCalendarEvents,
  listUpcomingCalendarEvents,
  unlinkMeetingCalendarEvent,
} from '@/lib/meetings/application/calendar'
import {
  deleteMeeting,
  getMeeting,
  renameMeeting,
  resumeMeeting,
  startMeeting,
  stopMeeting,
} from '@/lib/meetings/application/use-cases'
import type { CalendarEventReference } from '@/lib/meetings/calendar/events'
import {
  type FakeCalendar,
  fakeCalendarProviders,
  type FakeEvent,
  googleRefusal,
  OUTLOOK_OWNER,
} from '@/lib/meetings/calendar/providers.test-helpers'
import {
  MEETING_ATTENDEES_MAX,
  MEETING_INVITE_MAX_LENGTH,
  MEETING_TITLE_MAX_LENGTH,
} from '@/lib/meetings/constants'
import { formatMeetingDetails, readMeetingContent } from '@/lib/meetings/content'
import {
  addMeeting,
  addMember,
  addOrganization,
  as,
  HOUR_MS,
  meetingRow,
  MINUTE_MS,
  removeFixtures,
} from '@/lib/meetings/fixtures.test-helpers'
import { searchMeetings } from '@/lib/meetings/search'

const { accounts, linking } = vi.hoisted(() => {
  vi.stubEnv('MEETINGS', 'true')
  vi.stubEnv('ELEVENLABS_API_KEY', 'fixture')
  process.env.ACCESS_CONTROL_ENABLED = 'true'
  process.env.GOOGLE_CLIENT_ID = 'calendar-fixture-client'
  process.env.GOOGLE_CLIENT_SECRET = 'calendar-fixture-secret'
  process.env.MICROSOFT_CLIENT_ID = 'calendar-fixture-client'
  process.env.MICROSOFT_CLIENT_SECRET = 'calendar-fixture-secret'
  return { accounts: { available: true }, linking: [] as Promise<unknown>[] }
})
vi.mock('@/lib/credential-groups/scoped-availability', () => ({
  isScopedCredentialGroupsAvailable: async () => accounts.available,
}))
/** Holds on to the linking a start leaves behind, and drops other detached work. */
vi.mock('@/lib/core/utils/background', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/core/utils/background')>()),
  runDetached: (label: string, work: () => Promise<unknown>) => {
    if (label === 'meeting-calendar-link') linking.push(work())
  },
}))

const START = new Date('2026-12-08T18:00:00.000Z')
const at = (minutes: number) => new Date(START.getTime() + minutes * MINUTE_MS)
const GOOGLE = { provider: 'google', calendarId: 'owner@gmail.test' } as const
const OUTLOOK = { provider: 'microsoft', calendarId: 'AAMkAGcalendar=' } as const

let organizationId: string
let owner: string
let colleague: string
let groupId: string
let providers: ReturnType<typeof fakeCalendarProviders>
/** Answers Google's token endpoint. */
let renew: () => Response
let requested: string[]

beforeEach(async () => {
  accounts.available = true
  organizationId = await addOrganization()
  owner = await addMember(organizationId)
  colleague = await addMember(organizationId)
  providers = fakeCalendarProviders()
  renew = () => jsonResponse({ error: 'invalid_grant', error_description: 'Revoked.' }, 400)
  requested = []
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
    const request = new Request(input, init)
    requested.push(request.url)
    return request.url === 'https://oauth2.googleapis.com/token'
      ? renew()
      : providers.respond(request)
  })
  groupId = generateId()
  await db.insert(credentialGroup).values({
    id: groupId,
    organizationId,
    publicId: generateId(),
    name: 'Connected accounts',
    options: await Promise.all(
      (['google-calendar', 'outlook'] as const).map(async (provider) => {
        const policy = await getCredentialGroupProviderAdapter(provider).getPolicy(undefined, {})
        return {
          id: provider,
          provider,
          label: provider,
          authorizationAppId: policy.authorizationAppId,
          requiredScopes: policy.requiredScopes,
          scopeVersion: policy.scopeVersion,
          required: false,
          status: 'active' as const,
        }
      })
    ),
  })
  await db
    .insert(organizationSearchIntegration)
    .values({ organizationId, connectorType: 'google_calendar', approved: true })
})
afterEach(async () => {
  await Promise.allSettled(linking.splice(0))
  vi.restoreAllMocks()
})
afterAll(removeFixtures)

const enrollments = new Map<string, string>()
async function enroll(userId: string): Promise<string> {
  const known = enrollments.get(userId)
  if (known) return known
  const id = generateId()
  enrollments.set(userId, id)
  await db.insert(credentialGroupEnrollment).values({
    id,
    credentialGroupId: groupId,
    userId,
    email: `${userId}@example.test`,
    status: 'completed',
    invitationExpiresAt: new Date(Date.now() + HOUR_MS),
    invitedAt: new Date(),
    createdBy: userId,
  })
  return id
}

/** Connects an account whose calendar holds these events, returning the calendar. */
async function connect(
  provider: 'google' | 'microsoft',
  events: FakeEvent[],
  {
    userId = owner,
    id = provider === 'google' ? GOOGLE.calendarId : OUTLOOK.calendarId,
    refreshToken,
    ...values
  }: {
    userId?: string
    id?: string
    refreshToken?: string
  } & Partial<typeof credential.$inferInsert> = {}
): Promise<FakeCalendar & { credentialId: string }> {
  const option = provider === 'google' ? 'google-calendar' : 'outlook'
  const policy = await getCredentialGroupProviderAdapter(option).getPolicy(undefined, {})
  const accessToken = `token-${generateId()}`
  const credentialId = generateId()
  await db.insert(credential).values({
    id: credentialId,
    organizationId,
    type: 'managed_oauth',
    createdBy: userId,
    displayName: id,
    providerId: option,
    providerSubjectId: credentialId,
    credentialGroupEnrollmentId: await enroll(userId),
    credentialGroupOptionId: option,
    authorizationAppId: policy.authorizationAppId,
    managedOauthScopeVersion: policy.scopeVersion,
    managedOauthStatus: 'active',
    grantedScopes: policy.requiredScopes,
    encryptedOauthTokenSet: await encryptManagedOAuthTokenSet({ accessToken, refreshToken }),
    accessTokenExpiresAt: new Date(Date.now() + HOUR_MS),
    grantedAt: new Date(),
    ...values,
  })
  const calendar = { id, events, credentialId }
  providers[provider].set(accessToken, calendar)
  return calendar
}

const addOwnMeeting = (values: Partial<typeof meeting.$inferInsert> = {}) =>
  addMeeting(
    { userId: owner, organizationId },
    { startedAt: START, endedAt: at(30), titleSource: 'automatic', ...values }
  )
const list = (meetingId: string, userId = owner) =>
  listMeetingCalendarEvents.execute({ principal: as(userId), input: { organizationId, meetingId } })
const listed = async (meetingId: string) =>
  (await list(meetingId)).events.map(({ eventId }) => eventId)
/** Links an event as the route does, from what a client sent. */
const link = (meetingId: string, sent: object, userId = owner) => {
  const reference = linkMeetingCalendarEventContract.body?.parse({ ...GOOGLE, ...sent })
  if (!reference) throw new Error('Linking takes a body')
  return linkMeetingCalendarEvent.execute({
    principal: as(userId),
    input: { organizationId, meetingId, ...reference },
  })
}
const unlink = (meetingId: string, userId = owner) =>
  unlinkMeetingCalendarEvent.execute({
    principal: as(userId),
    input: { organizationId, meetingId },
  })
const rename = (meetingId: string, title: string) =>
  renameMeeting.execute({ principal: as(owner), input: { organizationId, meetingId, title } })
const invited = async (meetingId: string) =>
  (
    await db
      .select({ email: meetingAttendee.email })
      .from(meetingAttendee)
      .where(eq(meetingAttendee.meetingId, meetingId))
      .orderBy(meetingAttendee.email)
  ).map(({ email }) => email)
const named = async (meetingId: string) => {
  const { title, titleSource } = await meetingRow(meetingId)
  return [title, titleSource]
}

const weekly: FakeEvent = {
  id: 'weekly',
  title: 'Weekly sync',
  startsAt: START,
  seriesId: 'series',
  description: 'Agenda: <b>budget</b><br>and hiring',
  answer: 'accepted',
  people: [
    { email: 'Priya@Partner.test', name: 'Priya', organizer: true },
    { email: 'sam@partner.test' },
    { email: 'room-4@resource.calendar.google.com', name: 'Room 4', room: true },
  ],
}

const weeklyReference = { ...GOOGLE, eventId: 'weekly' }

describe('who may link', () => {
  it.each([
    ['a stranger', async () => addMember(organizationId)],
    [
      'someone it is shared with',
      async (id: string) => {
        await db.insert(meetingShare).values({ meetingId: id, userId: colleague })
        return colleague
      },
    ],
  ])('hides the meeting from %s, reading no calendar', async (_who, person) => {
    const id = await addOwnMeeting()
    const userId = await person(id)
    await connect('google', [weekly], { userId })
    const missing = { code: 'not_found', message: 'Meeting not found' }
    await expect(list(id, userId)).rejects.toMatchObject(missing)
    await expect(link(id, { eventId: 'weekly' }, userId)).rejects.toMatchObject(missing)
    await expect(unlink(id, userId)).rejects.toMatchObject(missing)
    expect(requested).toEqual([])
  })

  it('treats a deleted meeting as gone, even one deleted while its event was being read', async () => {
    const calendar = await connect('google', [weekly])
    const id = await addOwnMeeting()
    const remove = () =>
      deleteMeeting.execute({
        principal: as(owner),
        input: { organizationId, meetingId: id },
      })
    let removed: Promise<void> | undefined
    calendar.wait = () => {
      removed ??= remove()
      return removed
    }
    await expect(link(id, { eventId: 'weekly' })).rejects.toMatchObject({ code: 'not_found' })
    await expect(list(id)).rejects.toMatchObject({ code: 'not_found' })
    await expect(unlink(id)).rejects.toMatchObject({ code: 'not_found' })
    expect((await meetingRow(id)).calendarEvent).toBeNull()
  })

  it('leaves an imported meeting the people it came with', async () => {
    await connect('google', [weekly])
    const id = await addOwnMeeting({
      importSource: 'glean',
      importExternalId: generateId(),
      recorderDeviceId: null,
      sttModel: null,
      lastHeartbeatAt: null,
    })
    await db.insert(meetingAttendee).values({ meetingId: id, email: 'imported@partner.test' })
    await expect(link(id, { eventId: 'weekly' })).rejects.toMatchObject({ code: 'conflict' })
    await unlink(id)
    expect(await invited(id)).toEqual(['imported@partner.test'])
  })
})

describe('the events offered', () => {
  it('leaves out what the person was not at, on either provider', async () => {
    const id = await addOwnMeeting()
    const events: FakeEvent[] = [
      { id: 'kept', title: 'Kept', startsAt: START, answer: 'accepted' },
      { id: 'declined', startsAt: START, answer: 'declined' },
      { id: 'cancelled', startsAt: START, cancelled: true },
      { id: 'holiday', startsAt: START, allDay: true },
      { id: 'next-week', startsAt: at(7 * 24 * 60) },
    ]
    await connect('google', events)
    expect(await listed(id)).toEqual(['kept'])
    await connect(
      'microsoft',
      events.map((event) => ({ ...event, id: `ms-${event.id}`, title: 'Other' }))
    )
    expect((await listed(id)).sort()).toEqual(['kept', 'ms-kept'])
  })

  it('offers each occurrence of a series, the one it overlaps first and then the nearest', async () => {
    await connect('google', [
      { id: 'before', startsAt: at(-60), seriesId: 'series', minutes: 62 },
      { id: 'during', startsAt: at(2), seriesId: 'series' },
      { id: 'evening', startsAt: at(240), seriesId: 'series' },
      { id: 'after', startsAt: at(45), seriesId: 'series' },
    ])
    expect(await listed(await addOwnMeeting())).toEqual(['during', 'before', 'after', 'evening'])
  })

  it('shows an event on two connected calendars once, whatever each calls it', async () => {
    const meetup = { iCalUid: 'planning@partner.test', title: 'Planning' }
    await connect('google', [{ ...meetup, id: 'planning', startsAt: START }])
    await connect('microsoft', [
      { ...meetup, id: 'ms-planning', title: 'Planning (moved)', startsAt: START },
    ])
    const { events, calendars } = await list(await addOwnMeeting())
    expect(events.map(({ eventId }) => eventId)).toEqual(['planning'])
    expect(calendars).toEqual([
      { provider: 'google', account: GOOGLE.calendarId, status: 'read' },
      { provider: 'microsoft', account: OUTLOOK.calendarId, status: 'read' },
    ])
  })

  it('keeps apart events that only look alike', async () => {
    await connect('google', [
      { id: 'one', title: 'Interview', startsAt: START },
      { id: 'two', title: 'Interview', startsAt: START },
      { id: 'untitled', startsAt: START },
    ])
    await connect('microsoft', [
      { id: 'elsewhere', title: 'Interview', startsAt: START },
      { id: 'longer', title: 'Interview', startsAt: START, minutes: 60 },
      { id: 'later', title: 'Interview', startsAt: at(5) },
      { id: 'ms-untitled', startsAt: START },
      { id: 'next-occurrence', iCalUid: 'one@google.com', startsAt: at(60) },
    ])
    expect((await listed(await addOwnMeeting())).sort()).toEqual(
      [
        'elsewhere',
        'later',
        'longer',
        'ms-untitled',
        'next-occurrence',
        'one',
        'two',
        'untitled',
      ].sort()
    )
  })

  it('sends nothing to another host, whatever the next page is said to be', async () => {
    const calendar = await connect('microsoft', [{ id: 'first', startsAt: START }])
    calendar.nextLink = 'https://graph.microsoft.com.evil.test/v1.0/me/calendarView'
    expect(await listed(await addOwnMeeting())).toEqual(['first'])
    expect(requested.filter((url) => url.includes('evil'))).toEqual([])
  })

  it.each(['google', 'microsoft'] as const)('reads past the first page of %s', async (provider) => {
    await connect(provider, [
      ...Array.from({ length: 60 }, (_, index) => ({ id: `early-${index}`, startsAt: at(-600) })),
      { id: 'during', startsAt: START },
    ])
    expect((await listed(await addOwnMeeting()))[0]).toBe('during')
  })
})

describe('a calendar that cannot be read', () => {
  it('says none is connected when there is none, or the organization has no accounts', async () => {
    const id = await addOwnMeeting()
    await connect('google', [weekly], { userId: colleague })
    expect(await list(id)).toEqual({ calendars: [], events: [] })
    await connect('google', [weekly])
    expect((await list(id)).calendars).toHaveLength(1)
    accounts.available = false
    expect(await list(id)).toEqual({ calendars: [], events: [] })
  })

  const governBy = (config: object) =>
    db.insert(permissionGroup).values({
      id: generateId(),
      organizationId,
      name: 'Everyone',
      isDefault: true,
      createdBy: owner,
      config,
    })
  const limitSearch = (policy: object) =>
    db
      .update(organization)
      .set({
        metadata: {
          liveSearchPolicies: {
            google_calendar: {
              ...defaultLiveSearchPolicy('google_calendar'),
              accessMode: 'service_account',
              ...policy,
            },
          },
        },
      })
      .where(eq(organization.id, organizationId))
  it.each([
    [
      'Google Calendar is turned off',
      ['microsoft'],
      () =>
        db
          .update(organizationSearchIntegration)
          .set({ approved: false })
          .where(eq(organizationSearchIntegration.organizationId, organizationId)),
    ],
    [
      'only some calendars may be read',
      ['microsoft'],
      () => limitSearch({ mode: 'selected', included: ['team@partner.test'] }),
    ],
    ['attendees are hidden', ['microsoft'], () => limitSearch({ includeAttendees: false })],
    [
      'the group allows other integrations',
      ['google'],
      () => governBy({ allowedIntegrations: ['google_calendar_v2'] }),
    ],
    [
      'the group may not list events',
      ['google'],
      () => governBy({ deniedTools: ['outlook_calendar_list_events'] }),
    ],
  ])('leaves a calendar unread and unlinkable where %s', async (_case, left, restrict) => {
    await connect('google', [weekly])
    await connect('microsoft', [{ ...weekly, id: 'ms-weekly', title: 'Other' }])
    const id = await addOwnMeeting()
    await restrict()
    expect((await list(id)).calendars.map(({ provider }) => provider)).toEqual(left)
    const refused = left[0] === 'google' ? { ...OUTLOOK, eventId: 'ms-weekly' } : weeklyReference
    await expect(link(id, refused)).rejects.toMatchObject({ code: 'conflict' })
    expect(
      requested.some((url) => url.includes(left[0] === 'google' ? 'graph.' : 'googleapis'))
    ).toBe(false)
  })

  it('asks nobody to reconnect an account the organization no longer takes', async () => {
    await connect('google', [weekly], { managedOauthStatus: 'needs_reauth' })
    const id = await addOwnMeeting()
    expect((await list(id)).calendars).toHaveLength(1)
    const [{ options }] = await db
      .select({ options: credentialGroup.options })
      .from(credentialGroup)
      .where(eq(credentialGroup.id, groupId))
    await db
      .update(credentialGroup)
      .set({ options: options.map((option) => ({ ...option, status: 'disabled' as const })) })
      .where(eq(credentialGroup.id, groupId))
    expect((await list(id)).calendars).toEqual([])
  })

  it.each([
    ['is down', () => jsonResponse({ error: { code: 'ServiceUnavailable' } }, 503), 'unavailable'],
    ['answers with something else', () => new Response('<html>'), 'unavailable'],
    [
      'answers with far too much',
      () => jsonResponse({ id: OUTLOOK.calendarId, value: [], filler: 'x'.repeat(5 << 20) }),
      'unavailable',
    ],
    [
      'was never allowed',
      () => jsonResponse({ error: { code: 'ErrorAccessDenied' } }, 403),
      'reconnect',
    ],
  ])('keeps the events of the other when one %s', async (_case, refuse, status) => {
    await connect('google', [weekly])
    const outlook = await connect('microsoft', [{ id: 'unread', startsAt: START }])
    outlook.refuse = refuse
    const { events, calendars } = await list(await addOwnMeeting())
    expect(events.map(({ eventId }) => eventId)).toEqual(['weekly'])
    expect(calendars.map((calendar) => calendar.status)).toEqual(['read', status])
  })

  it.each([
    ['insufficientPermissions', 'reconnect'],
    ['rateLimitExceeded', 'unavailable'],
    ['accessNotConfigured', 'unavailable'],
  ])('tells what a Google refusal for %s means', async (reason, status) => {
    const calendar = await connect('google', [weekly])
    calendar.refuse = googleRefusal(reason)
    expect((await list(await addOwnMeeting())).calendars[0]?.status).toBe(status)
  })

  it('asks to reconnect one that expired, and one whose access was revoked at the provider', async () => {
    const id = await addOwnMeeting()
    await connect('google', [weekly], { managedOauthStatus: 'needs_reauth' })
    const revoked = await connect('google', [weekly], { id: 'second', refreshToken: 'dead' })
    providers.google.clear()
    const { calendars, events } = await list(id)
    expect(calendars.map(({ status }) => status)).toEqual(['reconnect', 'reconnect'])
    expect(events).toEqual([])
    const [{ status }] = await db
      .select({ status: credential.managedOauthStatus })
      .from(credential)
      .where(eq(credential.id, revoked.credentialId))
    expect(status).toBe('needs_reauth')
    await expect(link(id, { eventId: 'weekly' })).rejects.toMatchObject({
      code: 'conflict',
      message: 'Reconnect your calendar, then try again',
    })
  })

  it('renews a token the provider refuses early and reads on', async () => {
    const calendar = await connect('google', [weekly], { refreshToken: 'alive' })
    providers.google.clear()
    providers.google.set('renewed', calendar)
    renew = () => jsonResponse({ access_token: 'renewed', expires_in: 3599, token_type: 'Bearer' })
    expect(await listed(await addOwnMeeting())).toEqual(['weekly'])
  })
})

describe('linking', () => {
  it('stores what the calendar says, once per person and without rooms', async () => {
    await connect('google', [weekly])
    const id = await addOwnMeeting()
    await link(id, { eventId: 'weekly' })
    const row = await meetingRow(id)
    expect(row).toMatchObject({
      title: 'Weekly sync',
      titleSource: 'calendar',
      seriesKey: 'series',
    })
    expect(row.calendarEvent).toEqual({
      ...GOOGLE,
      eventId: 'weekly',
      linkedAt: expect.any(String),
      iCalUid: 'weekly@google.com',
      recurringEventId: 'series',
      scheduledStart: START.toISOString(),
      scheduledEnd: at(30).toISOString(),
      title: 'Weekly sync',
      description: 'Agenda: budget\nand hiring',
      ownAddress: GOOGLE.calendarId,
      replacedTitle: { title: 'Standup', titleSource: 'automatic' },
    })
    expect(await invited(id)).toEqual([GOOGLE.calendarId, 'priya@partner.test', 'sam@partner.test'])
  })

  it('names the organizer Outlook keeps apart, and nobody for an appointment without guests', async () => {
    await connect('microsoft', [
      { ...weekly, people: weekly.people },
      { id: 'alone', startsAt: at(60), title: 'Focus' },
    ])
    const id = await addOwnMeeting()
    const { attendees } = await link(id, { ...OUTLOOK, eventId: 'weekly' })
    expect(attendees).toEqual([
      { email: 'priya@partner.test', name: 'Priya', isOrganizer: true },
      { email: 'sam@partner.test', name: null, isOrganizer: false },
    ])
    expect((await link(id, { ...OUTLOOK, eventId: 'alone' })).attendees).toEqual([])
  })

  it('knows the owner by the address Outlook names them by, and no room as a person', async () => {
    await connect('microsoft', [
      {
        ...weekly,
        people: [...(weekly.people ?? []), { email: 'Room-5@Partner.test', room: 'typed' }],
      },
    ])
    const id = await addOwnMeeting()
    await link(id, { ...OUTLOOK, eventId: 'weekly' })
    expect(await invited(id)).toEqual(['priya@partner.test', 'sam@partner.test'])
    expect((await meetingRow(id)).calendarEvent?.ownAddress).toBe(OUTLOOK_OWNER)
  })

  it('links a meeting that is still being recorded', async () => {
    await connect('google', [{ ...weekly, startsAt: new Date(Date.now() - MINUTE_MS) }])
    const { id } = await startMeeting.execute({
      principal: as(owner),
      input: {
        organizationId,
        id: generateId(),
        timeZone: 'UTC',
        deviceId: 'mac-1',
        takeover: false,
      },
    })
    expect(await link(id, { eventId: 'weekly' })).toMatchObject({
      status: 'recording',
      title: 'Weekly sync',
    })
  })

  it('takes nothing from the client but which event it is', async () => {
    await connect('google', [weekly])
    const id = await addOwnMeeting()
    await link(id, {
      eventId: 'weekly',
      title: 'Forged',
      description: 'Forged',
      attendees: [{ email: 'forged@evil.test' }],
    })
    expect(JSON.stringify([await meetingRow(id), await invited(id)]).toLowerCase()).not.toContain(
      'forged'
    )
  })

  it.each([
    ['an event that is not there', { eventId: 'missing' }],
    ['an event of another calendar', { calendarId: 'colleague@gmail.test', eventId: 'weekly' }],
    ['a path in place of an ID', { eventId: '../../../users/me/calendarList' }],
    ['a path in place of a calendar', { calendarId: '..', eventId: 'weekly' }],
    ['an event they declined', { eventId: 'declined' }],
    ['an event far from the meeting', { eventId: 'next-week' }],
  ])('refuses %s and changes nothing', async (_case, reference) => {
    await connect('google', [
      weekly,
      { id: 'declined', startsAt: START, answer: 'declined' },
      { id: 'next-week', startsAt: at(7 * 24 * 60) },
    ])
    await connect('google', [weekly], { userId: colleague, id: 'colleague@gmail.test' })
    const id = await addOwnMeeting()
    const before = await meetingRow(id)
    await expect(link(id, reference)).rejects.toMatchObject({
      code: 'conflict',
      message: 'This event is no longer on your calendar',
    })
    expect(await meetingRow(id)).toEqual(before)
    expect(requested.every((url) => /\/calendars\/primary(\/events)?\?/.test(url))).toBe(true)
  })

  it('cleans and bounds what people typed into the event', async () => {
    const crowd = Array.from({ length: MEETING_ATTENDEES_MAX + 50 }, (_, index) => ({
      email: `guest-${index}@partner.test`,
    }))
    await connect('google', [
      {
        id: 'hostile',
        startsAt: START,
        title: `\u0000 Pay\nnow ${'😀'.repeat(MEETING_TITLE_MAX_LENGTH)}`,
        description: `\u0000${'long '.repeat(MEETING_INVITE_MAX_LENGTH)}`,
        iCalUid: 'x'.repeat(5_000),
        people: [
          ...crowd,
          { email: 'not an address' },
          { email: 'Boss@Partner.test', name: `\u0000${'B'.repeat(5_000)}`, organizer: true },
          { email: 'boss@partner.test' },
        ],
      },
    ])
    const id = await addOwnMeeting()
    const { title, attendees, calendarEvent } = await link(id, { eventId: 'hostile' })
    expect(title).toMatch(/^� Pay now (😀)+$/u)
    expect(title.length).toBeLessThanOrEqual(MEETING_TITLE_MAX_LENGTH)
    expect(calendarEvent?.description?.length).toBeLessThanOrEqual(MEETING_INVITE_MAX_LENGTH)
    expect(await invited(id)).toHaveLength(MEETING_ATTENDEES_MAX)
    expect(attendees[0]).toMatchObject({ email: 'boss@partner.test', isOrganizer: true })
    expect(attendees[0]?.name?.length).toBeLessThanOrEqual(200)
    expect((await meetingRow(id)).seriesKey).toBeNull()
  })

  it('says to try again when the calendar cannot be reached', async () => {
    const calendar = await connect('google', [weekly])
    calendar.refuse = () => jsonResponse({}, 500)
    await expect(link(await addOwnMeeting(), { eventId: 'weekly' })).rejects.toMatchObject({
      code: 'unavailable',
    })
  })

  it('records who linked and unlinked it, without what the event says', async () => {
    await connect('google', [weekly])
    const id = await addOwnMeeting()
    await link(id, { eventId: 'weekly' })
    await unlink(id)
    await unlink(id)
    const rows = await db
      .select({ action: auditLog.action, actorId: auditLog.actorId, metadata: auditLog.metadata })
      .from(auditLog)
      .where(and(eq(auditLog.resourceId, id), eq(auditLog.actorId, owner)))
      .orderBy(auditLog.createdAt)
    expect(rows.map(({ action }) => action)).toEqual([
      'meeting.calendar_event_linked',
      'meeting.calendar_event_unlinked',
    ])
    expect(JSON.stringify(rows)).not.toContain('Weekly')
  })
})

describe('the title', () => {
  it.each([
    ['automatic', 'Weekly sync', 'calendar'],
    ['summary', 'Weekly sync', 'calendar'],
    ['calendar', 'Weekly sync', 'calendar'],
    ['owner', 'Standup', 'owner'],
  ] as const)('given by %s becomes %s', async (titleSource, title, source) => {
    await connect('google', [weekly])
    const id = await addOwnMeeting({ titleSource })
    await link(id, { eventId: 'weekly' })
    expect(await named(id)).toEqual([title, source])
  })

  it('stays the owner’s when they rename the meeting while its event is being read', async () => {
    const calendar = await connect('google', [weekly])
    const id = await addOwnMeeting()
    let renamed: ReturnType<typeof rename> | undefined
    calendar.wait = () => {
      renamed ??= rename(id, 'Mine')
      return renamed
    }
    await link(id, { eventId: 'weekly' })
    expect(await named(id)).toEqual(['Mine', 'owner'])
    expect(await invited(id)).toContain('priya@partner.test')
  })

  it('comes back as it was once no event gives one, through any number of events', async () => {
    await connect('google', [
      weekly,
      { id: 'review', title: 'Review', startsAt: at(60) },
      { id: 'untitled', startsAt: at(120) },
    ])
    const id = await addOwnMeeting({ title: 'From the summary', titleSource: 'summary' })
    const original = ['From the summary', 'summary']
    await link(id, { eventId: 'weekly' })
    await link(id, { eventId: 'review' })
    expect(await named(id)).toEqual(['Review', 'calendar'])
    await unlink(id)
    expect(await named(id)).toEqual(original)
    await link(id, { eventId: 'weekly' })
    await link(id, { eventId: 'untitled' })
    expect(await named(id)).toEqual(original)
    await unlink(id)
    expect(await named(id)).toEqual(original)
  })

  it('counts as the owner’s when its origin was not recorded', async () => {
    const id = await addOwnMeeting({ titleSource: undefined })
    expect(await named(id)).toEqual(['Standup', 'owner'])
  })
})

describe('replacing and unlinking', () => {
  it('replaces everything that came from the earlier event', async () => {
    await connect('google', [
      weekly,
      {
        id: 'review',
        title: 'Review',
        startsAt: at(60),
        people: [{ email: 'lee@partner.test' }],
      },
    ])
    const id = await addOwnMeeting()
    await link(id, { eventId: 'weekly' })
    await link(id, { eventId: 'review' })
    expect(await named(id)).toEqual(['Review', 'calendar'])
    expect(await invited(id)).toEqual(['lee@partner.test'])
    const { calendarEvent, seriesKey } = await meetingRow(id)
    expect(calendarEvent).not.toHaveProperty('description')
    expect(seriesKey).toBe('review@google.com')
  })

  it('takes the event, its people and its title away, but no title of the owner’s', async () => {
    await connect('google', [weekly])
    const id = await addOwnMeeting()
    await link(id, { eventId: 'weekly' })
    expect(await unlink(id)).toMatchObject({ calendarEvent: null, attendees: [] })
    expect(await named(id)).toEqual(['Standup', 'automatic'])
    expect(await invited(id)).toEqual([])
    expect((await meetingRow(id)).seriesKey).toBeNull()

    await link(id, { eventId: 'weekly' })
    await rename(id, 'Mine')
    await unlink(id)
    expect(await named(id)).toEqual(['Mine', 'owner'])
  })
})

describe('who sees the event', () => {
  it('shows people it is shared with when and who, and the invite to its owner alone', async () => {
    await connect('google', [weekly])
    const id = await addOwnMeeting()
    await link(id, { eventId: 'weekly' })
    await rename(id, 'Catch-up')
    await db.insert(meetingShare).values({ meetingId: id, userId: colleague })
    const seenBy = async (userId: string) => {
      const reader = await loadMeetingReader({ userId, organizationId })
      const { meeting } = presentMeeting(
        await getMeeting.execute({
          principal: as(userId),
          input: { organizationId, meetingId: id },
        })
      )
      const details = formatMeetingDetails(await readMeetingContent(reader, id))
      const found = await searchMeetings(reader, { query: 'catch', limit: 5, timeoutMs: 5_000 })
      return { meeting, details, all: JSON.stringify([meeting, details, found]) }
    }

    const mine = await seenBy(owner)
    expect(mine.meeting.calendarEvent).toEqual({
      startsAt: START.toISOString(),
      endsAt: at(30).toISOString(),
      title: 'Weekly sync',
      description: 'Agenda: budget\nand hiring',
    })
    expect(mine.details).toContain('Agenda: budget')

    const theirs = await seenBy(colleague)
    expect(theirs.meeting.calendarEvent).toMatchObject({
      startsAt: START.toISOString(),
      title: null,
      description: null,
    })
    expect(theirs.meeting.attendees).toEqual(mine.meeting.attendees)
    expect(theirs.details).toContain('Priya <priya@partner.test>')
    expect(theirs.all).not.toContain('Agenda')
    expect(theirs.all).not.toContain('Weekly sync')
  })

  it('finds a linked meeting by who was invited, until it is unlinked', async () => {
    await connect('google', [weekly])
    const id = await addOwnMeeting()
    await addOwnMeeting()
    const reader = { userId: owner, organizationId }
    const withPriya = async (actor = reader) =>
      (
        await searchMeetings(actor, {
          query: '',
          limit: 5,
          timeoutMs: 5_000,
          involving: 'priya@partner.test',
        })
      ).map((match) => match.id)
    expect(await withPriya()).toEqual([])
    await link(id, { eventId: 'weekly' })
    expect(await withPriya()).toEqual([id])
    expect(await withPriya({ ...reader, userId: colleague })).toEqual([])
    await unlink(id)
    expect(await withPriya()).toEqual([])
  })
})

describe('linking at the start of a recording', () => {
  const fromNow = (minutes: number) => new Date(Date.now() + minutes * MINUTE_MS)
  const oneOnOne = (id: string, minutes: number, values: Partial<FakeEvent> = {}): FakeEvent => ({
    id,
    title: id,
    startsAt: fromNow(minutes),
    answer: 'accepted',
    people: [
      { email: 'priya@partner.test', name: 'Priya', organizer: true },
      { email: 'owner@partner.test' },
    ],
    ...values,
  })
  const startRecording = (id = generateId(), calendarEvent?: CalendarEventReference) =>
    startMeeting.execute({
      principal: as(owner),
      input: {
        organizationId,
        id,
        timeZone: 'UTC',
        deviceId: 'mac-1',
        takeover: true,
        calendarEvent,
      },
    })
  /** Starts a recording, and waits for what linking it leaves behind. */
  const started = async (id?: string, calendarEvent?: CalendarEventReference) => {
    const recording = await startRecording(id, calendarEvent)
    await Promise.all(linking.splice(0))
    return recording
  }
  /** The event a recorder that offered it names, as the route reads it. */
  const offered = (eventId: string) =>
    startMeetingContract.body?.parse({
      id: generateId(),
      timeZone: 'UTC',
      deviceId: generateId(),
      calendarEvent: { ...GOOGLE, eventId },
    }).calendarEvent
  const linkedTo = async (meetingId: string) =>
    (await meetingRow(meetingId)).calendarEvent?.eventId ?? null

  it('links the one event it is of, names it, and records that it did', async () => {
    await connect('google', [oneOnOne('pricing', 3, { title: 'Pricing call' })])
    const { id } = await started()
    expect(await linkedTo(id)).toBe('pricing')
    expect(await named(id)).toEqual(['Pricing call', 'calendar'])
    expect(await invited(id)).toEqual([
      GOOGLE.calendarId,
      'owner@partner.test',
      'priya@partner.test',
    ])
    const audits = await db
      .select({ action: auditLog.action, actorId: auditLog.actorId })
      .from(auditLog)
      .where(eq(auditLog.resourceId, id))
    expect(audits).toEqual([{ action: 'meeting.calendar_event_linked', actorId: owner }])
  })

  it('links one the owner organized without being listed in it', async () => {
    await connect('google', [
      oneOnOne('organized', 2, {
        answer: undefined,
        people: [{ email: 'priya@partner.test' }, { email: 'sam@partner.test' }],
      }),
    ])
    expect(await linkedTo((await started()).id)).toBe('organized')
  })

  it('leaves a meeting deleted while its calendars were being read', async () => {
    const calendar = await connect('google', [oneOnOne('deleted', 2)])
    const id = generateId()
    let removed: Promise<unknown> | undefined
    const input = { organizationId, meetingId: id }
    calendar.wait = () => {
      removed ??= stopMeeting
        .execute({ principal: as(owner), input: { ...input, capture: 1 } })
        .then(() => deleteMeeting.execute({ principal: as(owner), input }))
      return removed
    }
    await started(id)
    expect(await linkedTo(id)).toBeNull()
  })

  it('takes the one beginning nearest, an event under way included', async () => {
    await connect('google', [
      oneOnOne('earlier', -10),
      oneOnOne('long', -40, { minutes: 120 }),
      oneOnOne('next', 4),
    ])
    expect(await linkedTo((await started()).id)).toBe('next')
    providers.google.clear()
    await connect('google', [oneOnOne('long', -40, { minutes: 120 })])
    expect(await linkedTo((await started()).id)).toBe('long')
  })

  it('links nothing when two begin as near, but one event on two calendars is one', async () => {
    const soon = { startsAt: fromNow(5) }
    await connect('google', [oneOnOne('one', 5, soon), oneOnOne('two', 5, soon)])
    expect(await linkedTo((await started()).id)).toBeNull()

    providers.google.clear()
    const shared = { iCalUid: 'shared@partner.test', startsAt: fromNow(5) }
    await connect('google', [oneOnOne('shared', 5, shared)])
    await connect('microsoft', [oneOnOne('ms-shared', 5, shared)])
    expect(await linkedTo((await started()).id)).toBe('shared')
  })

  it('links the event the recorder offered, of two that begin as near', async () => {
    const soon = { startsAt: fromNow(1) }
    await connect('google', [oneOnOne('one', 1, soon), oneOnOne('two', 1, soon)])
    expect(await linkedTo((await started(undefined, offered('two'))).id)).toBe('two')
  })

  it('links the nearest meeting in place of an offered event it would not link by itself', async () => {
    await connect('google', [
      oneOnOne('declined', 2, { answer: 'declined' }),
      oneOnOne('far', 60),
      oneOnOne('nearby', 3),
    ])
    for (const eventId of ['declined', 'far', 'missing']) {
      expect(await linkedTo((await started(undefined, offered(eventId))).id)).toBe('nearby')
    }
  })

  it('links an event accepted on one calendar though answered maybe on another', async () => {
    const shared = { iCalUid: 'shared@partner.test', startsAt: fromNow(5) }
    await connect('google', [oneOnOne('maybe', 5, { ...shared, answer: 'tentative' })])
    await connect('microsoft', [oneOnOne('ms-accepted', 5, shared)])
    expect(await linkedTo((await started()).id)).toBe('ms-accepted')
  })

  it.each([
    ['they declined', oneOnOne('event', 2, { answer: 'declined' })],
    ['they answered maybe', oneOnOne('event', 2, { answer: 'tentative' })],
    [
      'they never answered',
      oneOnOne('event', 2, {
        answer: undefined,
        people: [{ email: 'priya@partner.test', organizer: true }, { email: 'sam@partner.test' }],
      }),
    ],
    ['has nobody else in it', oneOnOne('event', 2, { people: [] })],
    ['begins too long after the start', oneOnOne('event', 16)],
    ['ended just before the start', oneOnOne('event', -12, { minutes: 10 })],
  ])('ignores an event that %s', async (_case, event) => {
    const iCalUid = 'event@partner.test'
    await connect('google', [{ ...event, iCalUid }])
    await connect('microsoft', [{ ...event, iCalUid, id: 'ms-event' }])
    expect(await linkedTo((await started()).id)).toBeNull()
  })

  it('links none to a start sent again or a recording resumed', async () => {
    const calendar = await connect('google', [])
    const { id, capture } = await started()
    calendar.events.push(oneOnOne('later', 2))
    await started(id)
    const input = { organizationId, meetingId: id }
    await stopMeeting.execute({ principal: as(owner), input: { ...input, capture } })
    await resumeMeeting.execute({
      principal: as(owner),
      input: { ...input, capture: capture + 1, deviceId: 'mac-1' },
    })
    await Promise.all(linking.splice(0))
    expect(await linkedTo(id)).toBeNull()
  })

  it('starts without waiting for the calendar, and whatever it answers', async () => {
    const calendar = await connect('google', [oneOnOne('slow', 2)])
    const answer = createDeferred<void>()
    calendar.wait = () => answer.promise
    const { id, status } = await startRecording()
    expect(status).toBe('recording')
    answer.resolve()
    await Promise.all(linking.splice(0))
    expect(await linkedTo(id)).toBe('slow')

    calendar.wait = undefined
    calendar.refuse = () => jsonResponse({}, 500)
    const failed = await started()
    expect(failed.status).toBe('recording')
    expect(await linkedTo(failed.id)).toBeNull()
  })

  it('reads no calendar the organization turned off', async () => {
    await connect('google', [oneOnOne('google', 2)])
    await connect('microsoft', [oneOnOne('outlook', 6)])
    await db
      .update(organizationSearchIntegration)
      .set({ approved: false })
      .where(eq(organizationSearchIntegration.organizationId, organizationId))
    expect(await linkedTo((await started()).id)).toBe('outlook')
    expect(requested.some((url) => url.includes('googleapis'))).toBe(false)
  })

  it('keeps an event the owner linked while the calendars were being read', async () => {
    await connect('google', [oneOnOne('nearby', 2), oneOnOne('chosen', 60)])
    const outlook = await connect('microsoft', [])
    const id = generateId()
    let chosen: Promise<unknown> | undefined
    outlook.wait = () => {
      chosen ??= link(id, { eventId: 'chosen' })
      return chosen
    }
    await started(id)
    expect(await linkedTo(id)).toBe('chosen')
  })
})

describe('the meetings the recorder offers to record', () => {
  const fromNow = (minutes: number) => new Date(Date.now() + minutes * MINUTE_MS)
  const meetingAt = (id: string, minutes: number, values: Partial<FakeEvent> = {}): FakeEvent => ({
    id,
    title: id,
    startsAt: fromNow(minutes),
    answer: 'accepted',
    people: [{ email: 'priya@partner.test', organizer: true }, { email: 'owner@partner.test' }],
    ...values,
  })
  const listUpcoming = () =>
    listUpcomingCalendarEvents.execute({ principal: as(owner), input: { organizationId } })
  const upcoming = async () => (await listUpcoming()).events.map(({ eventId }) => eventId)

  it('lists those about to begin or just begun, soonest first, and nothing else', async () => {
    await connect('google', [
      meetingAt('in-ten', 10),
      meetingAt('just-begun', -3),
      meetingAt('begun-a-while', -8, { minutes: 30 }),
      meetingAt('in-one', 1),
      meetingAt('declined', 2, { answer: 'declined' }),
      meetingAt('maybe', 2, { answer: 'tentative' }),
      meetingAt('alone', 2, { people: [] }),
      meetingAt('later', 16),
      meetingAt('under-way', -11, { minutes: 60 }),
      meetingAt('over', -4, { minutes: 2 }),
    ])
    await connect('microsoft', [meetingAt('outlook', 5)])
    expect(await upcoming()).toEqual(['begun-a-while', 'just-begun', 'in-one', 'outlook', 'in-ten'])
  })

  it('says what it could read is not all while a connected calendar cannot be reached', async () => {
    expect(await listUpcoming()).toEqual({ events: [], complete: true })
    const google = await connect('google', [meetingAt('soon', 2)])
    await connect('microsoft', [meetingAt('outlook', 3)])
    google.refuse = () => jsonResponse({}, 500)
    const { events, complete } = await listUpcoming()
    expect([events.map(({ eventId }) => eventId), complete]).toEqual([['outlook'], false])
  })

  it('reads no calendar for a member who may not record', async () => {
    await connect('google', [meetingAt('soon', 2)])
    await db.insert(permissionGroup).values({
      id: generateId(),
      organizationId,
      name: 'Everyone',
      isDefault: true,
      createdBy: owner,
      config: { disableMeetingRecording: true },
    })
    await expect(
      listUpcomingCalendarEvents.execute({ principal: as(owner), input: { organizationId } })
    ).rejects.toMatchObject({ capability: 'meetings.record' })
    expect(requested).toEqual([])
  })
})
