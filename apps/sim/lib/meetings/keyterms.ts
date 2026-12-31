import { db } from '@sim/db'
import { meeting, organization, user } from '@sim/db/schema'
import { eq } from 'drizzle-orm'
import { selectAttendees } from '@/lib/meetings/attendees'

/** What a provider accepts of a list of key terms. */
interface KeytermLimits {
  maxTerms: number
  /** The most characters all of the terms may hold together. */
  maxTotalCharacters: number
  maxTermCharacters: number
  /** The most words one term may have. */
  maxTermWords: number
}

/** ElevenLabs' realtime limits. A longer term is a sentence, which biases nothing. */
const REALTIME_KEYTERM_LIMITS: KeytermLimits = {
  maxTerms: 100,
  maxTotalCharacters: 1_000,
  maxTermCharacters: 50,
  maxTermWords: Number.POSITIVE_INFINITY,
}

/** ElevenLabs' batch limits: more terms and no total, but at most five words to a term. */
export const BATCH_KEYTERM_LIMITS: KeytermLimits = {
  maxTerms: 1_000,
  maxTotalCharacters: Number.POSITIVE_INFINITY,
  maxTermCharacters: 50,
  maxTermWords: 5,
}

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
function clean(term: string, limits: KeytermLimits): string | null {
  const text = term
    .normalize('NFC')
    .replace(/[^\p{L}\p{M}\p{N}\s'’.&-]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  return text.length >= 2 &&
    [...text].length <= limits.maxTermCharacters &&
    text.split(' ').length <= limits.maxTermWords
    ? text
    : null
}

/**
 * The words a meeting's transcript should get right, most important first: the people in it, by
 * name, then the organization and the meeting's title. Each appears once, and the list stops
 * before it would pass the provider's limits.
 */
export function meetingKeyterms(
  { ownerName, attendeeNames, organizationName, title }: KeytermSources,
  limits: KeytermLimits = REALTIME_KEYTERM_LIMITS
): string[] {
  const terms: string[] = []
  const seen = new Set<string>()
  let characters = 0
  for (const candidate of [ownerName, ...attendeeNames, organizationName, title]) {
    const term = candidate && clean(candidate, limits)
    if (!term) continue
    const key = term.toLocaleLowerCase()
    if (seen.has(key)) continue
    const length = [...term].length
    if (terms.length === limits.maxTerms || characters + length > limits.maxTotalCharacters) break
    seen.add(key)
    terms.push(term)
    characters += length
  }
  return terms
}

/** What a meeting's speech sessions are biased toward, from the meeting as it stands now. */
export async function readMeetingKeyterms(
  meetingId: string,
  limits: KeytermLimits = REALTIME_KEYTERM_LIMITS
): Promise<string[]> {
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
  return meetingKeyterms(
    {
      ownerName: row.ownerName,
      attendeeNames: attendees.map(({ name }) => name),
      organizationName: row.organizationName,
      title: row.titleSource === 'automatic' ? null : row.title,
    },
    limits
  )
}
