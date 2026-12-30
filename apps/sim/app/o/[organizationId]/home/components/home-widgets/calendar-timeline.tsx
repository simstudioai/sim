'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { cn, OverflowText } from '@sim/emcn'
import type { OrganizationHomeCalendar } from '@/lib/api/contracts/organization-home'
import { formatHour, formatTime, formatTimeRange } from '@/lib/core/utils/date-display'

type CalendarEvent = OrganizationHomeCalendar['events'][number]

const MINUTE_MS = 60_000
/** A short meeting still needs room for its name and time. */
const MIN_MEETING_MINUTES = 30
/** A meeting this long has room for its name over its time; a shorter one sets them on one line. */
const STACKED_MEETING_MINUTES = 50
const MAX_MEETING_LANES = 3
/** An hour label this close to the current time would sit under it. */
const NOW_LABEL_CLEARANCE_MINUTES = 15
/** Where a day with nothing to center on opens: the start of a working day. */
const DEFAULT_SCROLL_MINUTE = 8 * 60

interface Meeting {
  event: CalendarEvent
  startMinute: number
  duration: number
}

/** A timed event's place in the day, clipped to the window it was read for. */
function toMeeting(event: CalendarEvent, windowStart: number, dayMinutes: number): Meeting {
  const start = Math.max(0, (Date.parse(event.startAt) - windowStart) / MINUTE_MS)
  const end = Math.min(dayMinutes, (Date.parse(event.endAt) - windowStart) / MINUTE_MS)
  const startMinute = Math.min(dayMinutes - 1, Math.floor(start))
  return { event, startMinute, duration: Math.max(1, Math.round(end - startMinute)) }
}

/**
 * Places meetings that overlap side by side, in as few lanes as each overlapping run needs. Past
 * the lanes the width can show, later meetings share a lane rather than shrink out of reading.
 */
function meetingLanes(meetings: readonly Meeting[]) {
  const placed = new Map<Meeting, { lane: number; lanes: number }>()
  let run: Meeting[] = []
  let laneEnds: number[] = []
  let runEnd = -1
  const closeRun = () => {
    for (const meeting of run) {
      const position = placed.get(meeting)
      if (position) position.lanes = Math.min(laneEnds.length, MAX_MEETING_LANES)
    }
    run = []
    laneEnds = []
  }
  for (const meeting of [...meetings].sort((a, b) => a.startMinute - b.startMinute)) {
    if (meeting.startMinute >= runEnd) closeRun()
    const end = meeting.startMinute + Math.max(meeting.duration, MIN_MEETING_MINUTES)
    const free = laneEnds.findIndex((laneEnd) => laneEnd <= meeting.startMinute)
    const lane = free === -1 ? laneEnds.length : free
    laneEnds[lane] = end
    placed.set(meeting, { lane: lane % MAX_MEETING_LANES, lanes: 1 })
    run.push(meeting)
    runEnd = Math.max(runEnd, end)
  }
  closeRun()
  return placed
}

function gridRow(startMinute: number, span = 1) {
  return `${startMinute + 1} / span ${span}`
}

function safeUrl(url: string | undefined) {
  return url?.startsWith('https://') ? url : undefined
}

/** The time now, in milliseconds, brought up to date every minute. */
export function useMinuteClock() {
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), MINUTE_MS)
    return () => clearInterval(timer)
  }, [])
  return now
}

/** The minute of the day the window covers that `now` falls in, or null when it falls outside it. */
function nowMinuteOf(window: OrganizationHomeCalendar['window'], now: number) {
  const start = Date.parse(window.startAt)
  if (now < start || now >= Date.parse(window.endAt)) return null
  return Math.floor((now - start) / MINUTE_MS)
}

/** The tint layers over a page-coloured base, so the hour lines under an event don't show through. */
const eventSurfaceClass =
  'relative flex min-w-0 rounded-md border border-[var(--border)] bg-[var(--bg)] bg-[image:linear-gradient(var(--surface-active),var(--surface-active))] px-2 py-1 has-[a:focus-visible]:ring-1 has-[a:focus-visible]:ring-[var(--focus-ring)] hover-hover:has-[a]:tint-hover'

interface EventNameProps {
  event: CalendarEvent
  time?: string
  /** Sets the time after the name on one line, for a meeting too short to stack them. */
  inline?: boolean
}

function EventName({ event, time, inline = false }: EventNameProps) {
  const href = safeUrl(event.url)
  const content = (
    <>
      <OverflowText label={event.title} className='text-sm text-[var(--text-primary)]' />
      {time &&
        (inline ? (
          <OverflowText
            label={time}
            className='shrink-[999] text-caption text-[var(--text-muted)] tabular-nums'
          />
        ) : (
          <span className='text-caption text-[var(--text-muted)] tabular-nums'>{time}</span>
        ))}
    </>
  )
  const className = inline
    ? 'flex min-w-0 flex-1 items-baseline gap-2'
    : 'grid min-w-0 flex-1 grid-cols-[minmax(0,1fr)] content-start gap-0.5'
  return href ? (
    <a
      href={href}
      target='_blank'
      rel='noopener noreferrer'
      className={cn(className, 'outline-none before:absolute before:inset-0 before:content-[""]')}
    >
      {content}
    </a>
  ) : (
    <div className={className}>{content}</div>
  )
}

interface CalendarTimelineProps {
  calendar: OrganizationHomeCalendar
  timeZone: string
  /** The time now, from the widget's {@link useMinuteClock}. */
  now: number
}

/**
 * One day as the platform draws it, in a 200px viewport that scrolls through the hours: all-day
 * events in a row on top, then an hour rail with each meeting placed by its start and length,
 * overlapping meetings side by side, and a line at the current time on today. The rail opens
 * centered on now, else on the day's first meeting.
 */
export function CalendarTimeline({ calendar, timeZone, now }: CalendarTimelineProps) {
  const viewport = useRef<HTMLDivElement>(null)
  const windowStart = Date.parse(calendar.window.startAt)
  /**
   * The rail's rows, one per minute of the window (an hour is 60px, twice a control's height): 23
   * or 25 hours on a day the clocks change.
   */
  const dayMinutes = Math.round((Date.parse(calendar.window.endAt) - windowStart) / MINUTE_MS)
  const hours = Array.from({ length: Math.ceil(dayMinutes / 60) }, (_, hour) => hour)
  const nowMinute = nowMinuteOf(calendar.window, now)
  const allDay = calendar.events.filter((event) => event.allDay)
  const meetings = calendar.events
    .filter((event) => !event.allDay)
    .map((event) => toMeeting(event, windowStart, dayMinutes))
  const lanes = meetingLanes(meetings)
  const firstMinute = meetings.reduce<number | null>(
    (first, meeting) =>
      first === null || meeting.startMinute < first ? meeting.startMinute : first,
    null
  )

  // Re-centers only when the day or its meetings change, never as the clock ticks underneath.
  const centeredOn = `${calendar.window.startAt}:${firstMinute ?? ''}`
  useLayoutEffect(() => {
    const root = viewport.current
    if (!root) return
    const marker =
      root.querySelector<HTMLElement>('[data-now]') ??
      root.querySelector<HTMLElement>('[data-first-meeting]') ??
      root.querySelector<HTMLElement>('[data-day-start]')
    const rail = root.querySelector<HTMLElement>('[data-rail]')
    if (!marker || !rail) return
    // Lands on an hour line so the viewport's edges never cut an hour label in half.
    const centered = marker.offsetTop - root.clientHeight / 2 - rail.offsetTop
    root.scrollTop = Math.max(0, rail.offsetTop + Math.floor(centered / 60) * 60)
  }, [centeredOn])

  return (
    <div
      ref={viewport}
      role='region'
      aria-label='Calendar schedule'
      className='relative h-50 overflow-y-auto overscroll-contain px-2'
    >
      {allDay.length > 0 && (
        <ul aria-label='All-day events' className='mb-1 grid gap-1'>
          {allDay.map((event) => (
            <li key={`${event.credentialId}:${event.id}`} className={eventSurfaceClass}>
              <EventName event={event} />
            </li>
          ))}
        </ul>
      )}
      <div
        data-rail
        className='grid grid-cols-[--spacing(14)_minmax(0,1fr)] gap-x-1 py-2'
        style={{ gridTemplateRows: `repeat(${dayMinutes}, 1px)` }}
      >
        {hours.map((hour) => (
          <span
            key={hour}
            data-day-start={hour * 60 === DEFAULT_SCROLL_MINUTE || undefined}
            aria-hidden='true'
            className='col-[1/-1] -mt-2 flex items-start gap-1 self-start text-caption text-[var(--text-muted)] after:mt-2 after:h-px after:flex-1 after:bg-[var(--border)] after:content-[""]'
            style={{
              gridRow: gridRow(hour * 60, 60),
              visibility:
                nowMinute !== null && Math.abs(hour * 60 - nowMinute) < NOW_LABEL_CLEARANCE_MINUTES
                  ? 'hidden'
                  : undefined,
            }}
          >
            <span className='w-14 shrink-0 tabular-nums'>
              {formatHour(windowStart + hour * 60 * MINUTE_MS, timeZone)}
            </span>
          </span>
        ))}
        {meetings.map((meeting) => {
          const position = lanes.get(meeting) ?? { lane: 0, lanes: 1 }
          return (
            <article
              key={`${meeting.event.credentialId}:${meeting.event.id}`}
              data-first-meeting={meeting.startMinute === firstMinute || undefined}
              className={cn(eventSurfaceClass, 'col-start-2 overflow-hidden')}
              style={{
                gridRow: gridRow(
                  meeting.startMinute,
                  Math.min(
                    dayMinutes - meeting.startMinute,
                    Math.max(meeting.duration, MIN_MEETING_MINUTES)
                  )
                ),
                width: `${100 / position.lanes}%`,
                marginLeft: `${(100 * position.lane) / position.lanes}%`,
              }}
            >
              <EventName
                event={meeting.event}
                time={formatTimeRange(meeting.event.startAt, meeting.event.endAt, timeZone)}
                inline={meeting.duration < STACKED_MEETING_MINUTES}
              />
            </article>
          )
        })}
        {/* The line passes under a meeting so it never strikes its text; the dot stays on top. */}
        {nowMinute !== null && (
          <span
            data-now
            aria-label='Current time'
            className='pointer-events-none col-[1/-1] flex items-center gap-1 self-center text-caption text-[var(--text-muted)] after:h-px after:flex-1 after:bg-[var(--text-muted)] after:content-[""]'
            style={{ gridRow: gridRow(nowMinute) }}
          >
            <span className='w-14 shrink-0 whitespace-nowrap tabular-nums'>
              {formatTime(windowStart + nowMinute * MINUTE_MS, timeZone)}
            </span>
            <span className='relative size-1.5 shrink-0 rounded-full bg-[var(--text-muted)]' />
          </span>
        )}
      </div>
    </div>
  )
}
