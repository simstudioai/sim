import type { meeting } from '@sim/db/schema'

type Title = Pick<typeof meeting.$inferSelect, 'title' | 'titleSource'>

/** The name a meeting has until it is given one: by its owner, its calendar event or its summary. */
export function automaticTitle({
  startedAt,
  timeZone,
}: Pick<typeof meeting.$inferSelect, 'startedAt' | 'timeZone'>): Title {
  const when = startedAt.toLocaleString('en-US', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone,
  })
  return { title: `Meeting on ${when}`, titleSource: 'automatic' }
}

/** A summary names a meeting that nobody and no calendar event did, and may name it again later. */
export function titleAfterSummary(current: Title, suggested: string): Title {
  const { titleSource } = current
  return suggested && (titleSource === 'automatic' || titleSource === 'summary')
    ? { title: suggested, titleSource: 'summary' }
    : current
}

/** A meeting's name without its calendar event: its own, or the one the event's took the place of. */
export function titleWithoutEvent({
  title,
  titleSource,
  calendarEvent,
}: Title & Pick<typeof meeting.$inferSelect, 'calendarEvent'>): Title {
  return (titleSource === 'calendar' && calendarEvent?.replacedTitle) || { title, titleSource }
}
