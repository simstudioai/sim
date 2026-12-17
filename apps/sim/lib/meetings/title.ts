import type { meeting } from '@sim/db/schema'

type TitledMeeting = Pick<
  typeof meeting.$inferSelect,
  'title' | 'titleSource' | 'startedAt' | 'timeZone'
>
type Title = Pick<TitledMeeting, 'title' | 'titleSource'>

/** The name a meeting has until it is given one: by its owner, its calendar event or its summary. */
export function automaticTitle({
  startedAt,
  timeZone,
}: Pick<TitledMeeting, 'startedAt' | 'timeZone'>): Title {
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

/**
 * A calendar event names any meeting its owner did not. Without one, or one without a title, a name
 * taken from an earlier event goes too.
 */
export function titleAfterLinking(meeting: TitledMeeting, eventTitle: string | undefined): Title {
  const { title, titleSource } = meeting
  if (eventTitle && titleSource !== 'owner') return { title: eventTitle, titleSource: 'calendar' }
  return titleSource === 'calendar' ? automaticTitle(meeting) : { title, titleSource }
}
