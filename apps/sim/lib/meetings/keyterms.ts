import { db } from '@sim/db'
import { meeting, organization, user } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { selectAttendees } from '@/lib/meetings/attendees'

/** The most terms one speech session is biased toward, as ElevenLabs' realtime API allows. */
const MAX_TERMS = 100
/** The most characters all of a session's terms may hold together. */
const MAX_TOTAL_CHARACTERS = 1_000
/** Long enough for any name; a longer one is a sentence, which biases nothing. */
const MAX_TERM_CHARACTERS = 50

export interface KeytermSources {
  ownerName: string
  /** Everyone invited, organizer first. */
  attendeeNames: (string | null)[]
  organizationName: string
  /** Null when the meeting has only the name it was given automatically. */
  title: string | null
}

/**
 * A term as a name is written: letters, digits and the marks names use, such as "O'Brien",
 * "Jean-Luc" or "AT&T". Anything else, emoji included, could have the provider refuse the session.
 */
function clean(term: string): string | null {
  const text = term
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\s'’.&-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length >= 2 && [...text].length <= MAX_TERM_CHARACTERS ? text : null
}

/**
 * The words a meeting's transcript should get right, most important first: the people in it, by
 * name, then the organization and the meeting's title. Each appears once, and the list stops
 * before it would pass the provider's limits.
 */
export function meetingKeyterms({
  ownerName,
  attendeeNames,
  organizationName,
  title,
}: KeytermSources): string[] {
  const terms: string[] = []
  const seen = new Set<string>()
  let characters = 0
  for (const candidate of [ownerName, ...attendeeNames, organizationName, title]) {
    const term = candidate && clean(candidate)
    if (!term) continue
    const key = term.toLocaleLowerCase()
    if (seen.has(key)) continue
    const length = [...term].length
    if (terms.length === MAX_TERMS || characters + length > MAX_TOTAL_CHARACTERS) break
    seen.add(key)
    terms.push(term)
    characters += length
  }
  return terms
}

/** What a meeting's speech sessions are biased toward, from the meeting as it stands now. */
export async function readMeetingKeyterms(meetingId: string): Promise<string[]> {
  const [[row], attendees] = await Promise.all([
    db
      .select({
        ownerName: user.name,
        organizationName: organization.name,
        title: meeting.title,
        titleSource: meeting.titleSource,
      })
      .from(meeting)
      .innerJoin(user, eq(user.id, meeting.ownerUserId))
      .innerJoin(organization, eq(organization.id, meeting.organizationId))
      .where(eq(meeting.id, meetingId)),
    selectAttendees(eq(meeting.id, meetingId)),
  ])
  if (!row) return []
  return meetingKeyterms({
    ownerName: row.ownerName,
    attendeeNames: attendees.map(({ name }) => name),
    organizationName: row.organizationName,
    title: row.titleSource === 'automatic' ? null : row.title,
  })
}
