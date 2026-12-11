import { db } from '@sim/db'
import {
  meeting,
  meetingAttendee,
  meetingNote,
  meetingSegment,
  meetingSummary,
  user,
} from '@sim/db/schema'
import { and, eq, gte, lt, ne, or, type SQL, sql } from 'drizzle-orm'
import { textArrayLiteral } from '@/lib/db/arrays'
import {
  loadMeetingReader,
  type MeetingActor,
  type MeetingReader,
  readableMeetings,
  transcriptUnavailable,
} from '@/lib/meetings/access'
import { formatMeetingLine, type MeetingLine } from '@/lib/meetings/content'
import { significantTerms } from '@/lib/sim-search/live/text-match'

/** A meeting has at most this many passages of its transcript in one search. */
const PASSAGES_PER_MEETING = 2
/** Transcript lines one passage covers: a match, with what was said around it. */
const PASSAGE_LINES = 12
/** Two letters can name a thing, such as `AI` or `Q3`. */
const MIN_TERM_LENGTH = 2
/** Characters of a summary or of notes a search reads, to show the part that matched. */
const TEXT_CHARACTERS = 20_000

export interface MeetingSearch {
  query: string
  limit: number
  timeoutMs: number
  startedFrom?: Date | undefined
  startedBefore?: Date | undefined
  oldestFirst?: boolean | undefined
  /** Only meetings this person recorded or was invited to: `me`, or an email address. */
  involving?: string | undefined
  /** Meetings the searcher already has in front of them. */
  except?: readonly string[] | undefined
}

/** What one search result shows of a meeting. `note` is only ever the searcher's own. */
export interface MeetingMatch {
  id: string
  title: string
  startedAt: Date
  updatedAt: Date
  timeZone: string
  kind: 'summary' | 'note' | 'transcript'
  /** The first line of a transcript passage. */
  seq: number | null
  text: string
}

interface MatchRow extends Record<string, unknown> {
  id: string
  title: string
  started_at: string
  updated_at: string
  time_zone: string
  kind: MeetingMatch['kind']
  seq: number | null
  gist: string | null
  body: string | null
  lines:
    | Pick<MeetingLine, 'kind' | 'track' | 'speakerLabel' | 'text' | 'startMs' | 'endMs'>[]
    | null
}

/** The words worth looking for, as the `simple` text search configuration splits them. */
function searchTerms(query: string): string[] {
  const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  return [...new Set(wordsOf(significantTerms(query, MIN_TERM_LENGTH).join(' ') || query))]
}

function involves(reader: MeetingReader, person: string): SQL | undefined {
  const email =
    person === 'me'
      ? db
          .select({ email: sql<string>`lower(${user.email})` })
          .from(user)
          .where(eq(user.id, reader.userId))
      : sql`${person}`
  return or(
    sql`${meeting.ownerUserId} IN (SELECT id FROM ${user} WHERE lower(email) = (${email}))`,
    sql`EXISTS (SELECT 1 FROM ${meetingAttendee} a WHERE a.meeting_id = ${meeting.id} AND a.email = (${email}))`
  )
}

/**
 * The meetings a person may open that match a search, best first. What they may read is settled
 * before anything is matched: summaries and titles of those meetings, their own notes, and the
 * transcripts they may still see. A question rarely holds every word of the text it is about, so
 * any word matches, and what holds more of them ranks higher. Without words it lists meetings.
 */
export async function searchMeetings(
  actor: MeetingActor,
  search: MeetingSearch
): Promise<MeetingMatch[]> {
  const reader = await loadMeetingReader(actor)
  const readable = sql`
    SELECT ${meeting.id} AS id, ${meeting.title} AS title, ${meeting.titleSearch} AS title_search,
      ${meeting.startedAt} AS started_at, ${meeting.updatedAt} AS updated_at,
      ${meeting.timeZone} AS time_zone, ${eq(meeting.ownerUserId, reader.userId)} AS owned,
      (${transcriptUnavailable(reader)}) IS NULL AS transcript_readable
    FROM ${meeting}
    WHERE ${and(
      readableMeetings(reader),
      search.startedFrom ? gte(meeting.startedAt, search.startedFrom) : undefined,
      search.startedBefore ? lt(meeting.startedAt, search.startedBefore) : undefined,
      search.involving ? involves(reader, search.involving) : undefined,
      ...(search.except ?? []).map((id) => ne(meeting.id, id))
    )}`
  const terms = searchTerms(search.query)
  if (!terms.length && search.query.trim()) return []
  const order = search.oldestFirst
    ? sql`score DESC, started_at ASC, id, seq`
    : sql`score DESC, started_at DESC, id, seq`
  const matches = terms.length ? matching(terms) : LISTING
  const rows = await db.transaction(
    async (tx) => {
      await tx.execute(sql.raw(`SET LOCAL statement_timeout = ${Math.ceil(search.timeoutMs)}`))
      return tx.execute<MatchRow>(sql`
        WITH readable AS MATERIALIZED (${readable}),
        found AS MATERIALIZED (
          SELECT * FROM (${matches}) matches ORDER BY ${order} LIMIT ${search.limit}
        )
        SELECT found.*, shown.gist, shown.body, passage.lines
        FROM found
        LEFT JOIN LATERAL (
          SELECT s.gist, left(s.body, ${TEXT_CHARACTERS}) AS body FROM ${meetingSummary} s
          WHERE found.kind = 'summary' AND s.meeting_id = found.id
          UNION ALL
          SELECT NULL, left(n.content, ${TEXT_CHARACTERS}) FROM ${meetingNote} n
          WHERE found.kind = 'note' AND n.meeting_id = found.id
        ) shown ON true
        LEFT JOIN LATERAL (
          SELECT json_agg(json_build_object('kind', l.kind, 'track', l.track,
            'speakerLabel', l.speaker_label, 'text', l.text,
            'startMs', l.start_ms, 'endMs', l.end_ms) ORDER BY l.seq) AS lines
          FROM (
            SELECT * FROM ${meetingSegment} around
            WHERE around.meeting_id = found.id AND around.seq >= found.seq
            ORDER BY around.seq LIMIT ${PASSAGE_LINES}
          ) l
          WHERE found.kind = 'transcript'
        ) passage ON true
        ORDER BY ${order}`)
    },
    { accessMode: 'read only' }
  )
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    startedAt: timestampOf(row.started_at),
    updatedAt: timestampOf(row.updated_at),
    timeZone: row.time_zone,
    kind: row.kind,
    seq: row.seq,
    text:
      row.lines?.map(formatMeetingLine).join('\n') ??
      [row.gist, row.body].filter(Boolean).join('\n\n'),
  }))
}

/** A raw query returns a `timestamp` as the UTC text Postgres holds. */
const timestampOf = (value: string): Date => new Date(`${value.replace(' ', 'T')}Z`)

const RESULT = sql`id, title, started_at, updated_at, time_zone`

/** Every readable meeting, for a search without words. */
const LISTING = sql`SELECT ${RESULT}, 'summary' AS kind, NULL::int AS seq, 0 AS score FROM readable`

/** What holds any of the terms, scored by how many of them it holds. */
function matching(terms: string[]): SQL {
  const words = textArrayLiteral(terms)
  const held = (vector: SQL) =>
    sql`(SELECT count(*)::int FROM unnest(${words}) word WHERE ${vector} @@ to_tsquery('simple', word))`
  return sql`
    SELECT ${RESULT}, CASE WHEN shared > 0 THEN 'summary' ELSE 'note' END AS kind,
      NULL::int AS seq, greatest(shared, noted) AS score
    FROM (
      SELECT r.*, ${held(sql`(r.title_search || coalesce(s.search, ''::tsvector))`)} AS shared,
        ${held(sql`coalesce(n.search, ''::tsvector)`)} AS noted
      FROM readable r
      LEFT JOIN ${meetingSummary} s ON s.meeting_id = r.id
      LEFT JOIN ${meetingNote} n ON n.meeting_id = r.id AND r.owned
    ) described
    WHERE shared > 0 OR noted > 0
    UNION ALL
    SELECT ${RESULT}, 'transcript', first_seq, held
    FROM (
      SELECT *, row_number() OVER (PARTITION BY meeting_id ORDER BY held DESC, first_seq) AS nth
      FROM (
        SELECT line.meeting_id, line.seq / ${PASSAGE_LINES} AS passage,
          min(line.seq) AS first_seq, count(DISTINCT word)::int AS held
        FROM ${meetingSegment} line
        JOIN unnest(${words}) word ON line.search @@ to_tsquery('simple', word)
        WHERE line.meeting_id = ANY(ARRAY(SELECT id FROM readable WHERE transcript_readable))
          AND line.search @@ to_tsquery('simple', ${terms.join(' | ')})
        GROUP BY 1, 2
      ) spoken
    ) passages
    JOIN readable ON readable.id = passages.meeting_id
    WHERE nth <= ${PASSAGES_PER_MEETING}`
}
