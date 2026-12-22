import { isValidTimezone } from '@sim/utils/timezone'
import { z } from 'zod'
import { jsonQueryValue, organizationIdSchema } from '@/lib/api/contracts/primitives'
import { defineRouteContract } from '@/lib/api/contracts/types'
import { ORGANIZATION_VIEWER_ACCOUNT_LIMIT } from '@/lib/credential-groups/limits'
import {
  HOME_CALENDAR_ATTENDEE_LIMIT,
  HOME_CALENDAR_EVENT_LIMIT,
  HOME_CALENDAR_ID_LIMIT,
  HOME_CALENDAR_LIST_LIMIT,
  HOME_CALENDAR_PICK_LIMIT,
  HOME_EMAIL_THREAD_LIMIT,
  HOME_TEXT_LIMITS,
  HOME_WIDGET_ACCOUNT_LIMIT,
} from '@/lib/organizations/home/limits'

const paramsSchema = z.object({ id: organizationIdSchema })
const credentialIdSchema = z.string().min(1).max(128)
const calendarIdSchema = z.string().min(1).max(HOME_CALENDAR_ID_LIMIT)

const homeWidgetAccountSchema = z.object({
  credentialId: credentialIdSchema,
  displayName: z.string().max(512),
  /**
   * What this read found for the account. `not_offered` means the organization or the viewer's
   * permission group no longer allows the provider, and `not_read` that the account fell past the
   * per-read account limit.
   */
  state: z.enum(['ready', 'needs_reauth', 'not_offered', 'unavailable', 'not_read']),
})
export type HomeWidgetAccount = z.output<typeof homeWidgetAccountSchema>

const homeEmailThreadSchema = z.object({
  id: z.string().min(1).max(512),
  credentialId: credentialIdSchema,
  sender: z.string().max(HOME_TEXT_LIMITS.name),
  subject: z.string().max(HOME_TEXT_LIMITS.title),
  receivedAt: z.iso.datetime(),
  /** Messages in the thread, when the provider groups them and there is more than one. */
  messageCount: z.number().int().min(2).optional(),
  url: z.string().url().max(2048),
})

export const getOrganizationHomeEmailContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/home/email',
  params: paramsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      accounts: z.array(homeWidgetAccountSchema).max(ORGANIZATION_VIEWER_ACCOUNT_LIMIT),
      threads: z.array(homeEmailThreadSchema).max(HOME_EMAIL_THREAD_LIMIT),
    }),
  },
})
export type OrganizationHomeEmail = z.output<
  typeof getOrganizationHomeEmailContract.response.schema
>

const homeCalendarEventSchema = z.object({
  id: z.string().min(1).max(1024),
  credentialId: credentialIdSchema,
  title: z.string().max(HOME_TEXT_LIMITS.title),
  allDay: z.boolean(),
  startAt: z.iso.datetime(),
  endAt: z.iso.datetime(),
  url: z.string().url().max(2048).optional(),
  people: z
    .array(z.object({ name: z.string().max(HOME_TEXT_LIMITS.name) }))
    .max(HOME_CALENDAR_ATTENDEE_LIMIT),
})

export const getOrganizationHomeCalendarContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/home/calendar',
  params: paramsSchema,
  query: z.object({
    date: z.iso.date({ error: 'Expected a calendar date in YYYY-MM-DD form' }),
    timeZone: z
      .string()
      .min(1)
      .max(64)
      .refine(isValidTimezone, 'Expected an IANA timezone such as America/Los_Angeles'),
    /** The calendar picked for an account, by its credential; an account left out reads its primary one. */
    calendars: jsonQueryValue(
      z
        .record(credentialIdSchema, calendarIdSchema)
        .refine((picks) => Object.keys(picks).length <= HOME_CALENDAR_PICK_LIMIT, {
          message: `Expected at most ${HOME_CALENDAR_PICK_LIMIT} calendar picks`,
        })
    ).optional(),
  }),
  response: {
    mode: 'json',
    schema: z.object({
      accounts: z.array(homeWidgetAccountSchema).max(ORGANIZATION_VIEWER_ACCOUNT_LIMIT),
      /** The instants that bound the requested day in the requested zone. */
      window: z.object({ startAt: z.iso.datetime(), endAt: z.iso.datetime() }),
      events: z.array(homeCalendarEventSchema).max(HOME_CALENDAR_EVENT_LIMIT),
    }),
  },
})
export type OrganizationHomeCalendar = z.output<
  typeof getOrganizationHomeCalendarContract.response.schema
>

const homeCalendarOptionSchema = z.object({
  credentialId: credentialIdSchema,
  id: calendarIdSchema,
  name: z.string().max(HOME_TEXT_LIMITS.title),
  /** The account's own calendar, which Home reads until the viewer picks another. */
  primary: z.boolean(),
})

export const getOrganizationHomeCalendarsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/home/calendars',
  params: paramsSchema,
  response: {
    mode: 'json',
    schema: z.object({
      accounts: z.array(homeWidgetAccountSchema).max(ORGANIZATION_VIEWER_ACCOUNT_LIMIT),
      calendars: z
        .array(homeCalendarOptionSchema)
        .max(HOME_CALENDAR_LIST_LIMIT * HOME_WIDGET_ACCOUNT_LIMIT),
    }),
  },
})
export type OrganizationHomeCalendars = z.output<
  typeof getOrganizationHomeCalendarsContract.response.schema
>
