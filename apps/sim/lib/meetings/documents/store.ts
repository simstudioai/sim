import { meeting, meetingNote, meetingSummary } from '@sim/db/schema'
import type { MeetingDocPart } from '@sim/realtime-protocol/rooms'
import { eq, sql } from 'drizzle-orm'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { type SummaryPage, summaryMarkdown } from '@/lib/meetings/summary/page'

/** A meeting's notes or summary as one Markdown document. */
export interface MeetingDoc {
  /**
   * One more than the version of the row that holds it, so that 1 says there is no row yet: the
   * relay takes 0 for a version it does not know, and a row starts at 1.
   */
  version: number
  markdown: string
}

/**
 * The document as it is saved. A meeting without notes has an empty one, since notes can be started
 * at any time; one without a summary has none.
 */
export async function readMeetingDoc(
  executor: DbOrTx,
  meetingId: string,
  part: MeetingDocPart
): Promise<MeetingDoc | null> {
  if (part === 'notes') {
    const [row] = await executor
      .select({ content: meetingNote.content, version: meetingNote.version })
      .from(meetingNote)
      .where(eq(meetingNote.meetingId, meetingId))
    return { version: (row?.version ?? 0) + 1, markdown: row?.content ?? '' }
  }
  const [row] = await executor
    .select({
      gist: meetingSummary.gist,
      body: meetingSummary.body,
      version: meetingSummary.version,
    })
    .from(meetingSummary)
    .where(eq(meetingSummary.meetingId, meetingId))
  return row ? { version: row.version + 1, markdown: summaryMarkdown(row) } : null
}

/** What its owner made of a document. */
export type MeetingDocEdit =
  | { part: 'notes'; content: string }
  | ({ part: 'summary' } & SummaryPage)

/**
 * Saves an owner's edit, returning the document's new version. The caller holds the meeting's lock
 * and has read the document under it. Notes leave the meeting itself alone: it says when it last
 * changed to everyone who can open it.
 */
export async function writeMeetingDoc(
  tx: DbTransaction,
  meetingId: string,
  edit: MeetingDocEdit
): Promise<number> {
  const now = new Date()
  if (edit.part === 'notes') {
    const [row] = await tx
      .insert(meetingNote)
      .values({ meetingId, content: edit.content, updatedAt: now })
      .onConflictDoUpdate({
        target: meetingNote.meetingId,
        set: { content: edit.content, version: sql`${meetingNote.version} + 1`, updatedAt: now },
      })
      .returning({ version: meetingNote.version })
    return row.version + 1
  }
  const [row] = await tx
    .update(meetingSummary)
    .set({
      gist: edit.gist,
      body: edit.body,
      version: sql`${meetingSummary.version} + 1`,
      editedByOwnerAt: sql`coalesce(${meetingSummary.editedByOwnerAt}, ${sql.param(now, meetingSummary.editedByOwnerAt)})`,
    })
    .where(eq(meetingSummary.meetingId, meetingId))
    .returning({ version: meetingSummary.version })
  await tx.update(meeting).set({ updatedAt: now }).where(eq(meeting.id, meetingId))
  return row.version + 1
}
