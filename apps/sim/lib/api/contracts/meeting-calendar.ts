import { z } from 'zod'
import { defineRouteContract } from '@/lib/api/contracts'
import {
  calendarEventReferenceSchema,
  meetingParams,
  meetingResponse,
  organizationMeetingsParams,
} from '@/lib/api/contracts/meetings'
import { MEETING_CALENDAR_EVENTS_MAX } from '@/lib/meetings/constants'

const { provider } = calendarEventReferenceSchema.shape

const nearbyEventSchema = calendarEventReferenceSchema.extend({
  /** The connected account whose calendar it is on. */
  account: z.string(),
  title: z.string().nullable(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
})
export type NearbyCalendarEvent = z.output<typeof nearbyEventSchema>

export const listMeetingCalendarEventsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/meetings/[meetingId]/calendar-events',
  params: meetingParams,
  response: {
    mode: 'json',
    schema: z.object({
      /**
       * Every calendar the owner has connected, and whether it could be read: `reconnect` waits for
       * the owner, `unavailable` may pass. Empty when none is connected.
       */
      calendars: z.array(
        z.object({
          provider,
          account: z.string(),
          status: z.enum(['read', 'reconnect', 'unavailable']),
        })
      ),
      /** The events around the meeting, the likeliest first. */
      events: z.array(nearbyEventSchema).max(MEETING_CALENDAR_EVENTS_MAX),
    }),
  },
})

const calendarEventPath = '/api/organizations/[id]/meetings/[meetingId]/calendar-event'

export const linkMeetingCalendarEventContract = defineRouteContract({
  method: 'PUT',
  path: calendarEventPath,
  params: meetingParams,
  body: calendarEventReferenceSchema,
  response: meetingResponse,
})

export const unlinkMeetingCalendarEventContract = defineRouteContract({
  method: 'DELETE',
  path: calendarEventPath,
  params: meetingParams,
  response: meetingResponse,
})

/**
 * For the recorder, to offer to record what is about to begin: the events the person organized or
 * accepted, with someone else in it, beginning within 15 minutes or in the last 10 and not yet over,
 * soonest first. Empty when no calendar is connected; a calendar to reconnect adds none.
 */
export const listUpcomingCalendarEventsContract = defineRouteContract({
  method: 'GET',
  path: '/api/organizations/[id]/meetings/upcoming-events',
  params: organizationMeetingsParams,
  response: {
    mode: 'json',
    schema: z.object({
      events: z.array(nearbyEventSchema.omit({ account: true })).max(MEETING_CALENDAR_EVENTS_MAX),
      /**
       * False while a connected calendar cannot be reached: its meetings are missing, so those
       * listed before and not now may still be on.
       */
      complete: z.boolean(),
    }),
  },
})
