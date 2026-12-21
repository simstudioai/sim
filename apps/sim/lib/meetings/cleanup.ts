import { dbFor } from '@sim/db'
import {
  copilotChats,
  type DataRetentionSettings,
  meeting,
  meetingChat,
  meetingPassage,
  meetingSegment,
  meetingSpeaker,
  meetingSpeakerTurn,
  organization,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  lt,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { departedCutoff, purgeCutoff, transcriptCutoff } from '@/lib/meetings/retention'
import { deleteCopilotChatTx } from '@/lib/mothership/chat/deletion'
import { deliverRunStops } from '@/lib/mothership/request/application/stop-delivery'

const logger = createLogger('MeetingCleanup')
const cleanupDb = dbFor('cleanup')

const MEETING_PAGE_SIZE = 100
const LINE_BATCH_SIZE = 1_000

interface MeetingChat {
  meetingId: string
  chatId: string
  userId: string
}

/** What an organization's settings say is due, or undefined when they keep everything. */
type DueBy = (settings: DataRetentionSettings | null) => SQL | undefined

/**
 * Decides, once and for good, what of an organization's is to go: it is marked, and from then on
 * no reader sees it, nothing restores it, and no setting saves it. The organization is held
 * meanwhile, so a change to its settings either comes first and is followed, or waits. That is as
 * long as it takes to mark a page: a meeting something else has locked is left for the next run.
 */
async function markDue(
  organizationId: string,
  dueBy: DueBy,
  mark: Partial<typeof meeting.$inferInsert>
): Promise<number> {
  return cleanupDb.transaction(async (tx) => {
    const [owner] = await tx
      .select({ settings: organization.dataRetentionSettings })
      .from(organization)
      .where(eq(organization.id, organizationId))
      .for('share')
    const due = owner && dueBy(owner.settings)
    if (!due) return 0
    const rows = await tx
      .select({ id: meeting.id })
      .from(meeting)
      .where(and(eq(meeting.organizationId, organizationId), due))
      .limit(MEETING_PAGE_SIZE)
      .for('update', { skipLocked: true })
    const ids = rows.map(({ id }) => id)
    if (ids.length > 0) await tx.update(meeting).set(mark).where(inArray(meeting.id, ids))
    return ids.length
  })
}

const transcriptDue: DueBy = (settings) => {
  const cutoff = transcriptCutoff(settings)
  return cutoff
    ? and(
        isNull(meeting.importSource),
        isNull(meeting.transcriptDeletedAt),
        lt(meeting.startedAt, cutoff)
      )
    : undefined
}

const purgeDue: DueBy = (settings) => {
  const cutoff = purgeCutoff(settings)
  return and(
    isNull(meeting.purgeStartedAt),
    or(
      lt(meeting.ownerLeftAt, departedCutoff()),
      cutoff ? and(isNull(meeting.ownerLeftAt), lt(meeting.deletedAt, cutoff)) : undefined
    )
  )
}

/** Deletes a marked transcript. A run that is cut short is taken up by the next one. */
async function deleteTranscript(meetingId: string): Promise<void> {
  await deleteLines(meetingId)
  await cleanupDb
    .update(meeting)
    .set({ transcriptDeleting: false })
    .where(eq(meeting.id, meetingId))
}

/** Lines go a batch at a time, so no statement holds many rows; their search passages go with them. */
async function deleteLines(meetingId: string): Promise<void> {
  await cleanupDb.delete(meetingPassage).where(eq(meetingPassage.meetingId, meetingId))
  for (;;) {
    const deleted = await cleanupDb
      .delete(meetingSegment)
      .where(
        and(
          eq(meetingSegment.meetingId, meetingId),
          inArray(
            meetingSegment.seq,
            cleanupDb
              .select({ seq: meetingSegment.seq })
              .from(meetingSegment)
              .where(eq(meetingSegment.meetingId, meetingId))
              .orderBy(asc(meetingSegment.seq))
              .limit(LINE_BATCH_SIZE)
          )
        )
      )
    if (deleted.count < LINE_BATCH_SIZE) break
  }
  // Names come from what was said, so they go with it, once nothing is left to name.
  await cleanupDb.delete(meetingSpeakerTurn).where(eq(meetingSpeakerTurn.meetingId, meetingId))
  await cleanupDb.delete(meetingSpeaker).where(eq(meetingSpeaker.meetingId, meetingId))
}

/** The meeting goes last, so a run that stops partway finds it, and what is left of it, again. */
async function purgeMeeting(meetingId: string, chats: MeetingChat[]): Promise<boolean> {
  for (const chat of chats) {
    const removed = await cleanupDb.transaction((tx) => deleteCopilotChatTx(tx, chat))
    if (removed) deliverRunStops(removed.stoppedRuns)
  }
  await deleteLines(meetingId)
  await cleanupDb.delete(meeting).where(eq(meeting.id, meetingId))
  return true
}

/**
 * Every chat about these meetings: each person's current one, and any they deleted before asking
 * again, which only its own mark still ties to the meeting.
 */
async function listMeetingChats(meetingIds: string[]): Promise<MeetingChat[]> {
  const mark = sql<string>`${copilotChats.config} -> 'meeting' ->> 'id'`
  const chat = { chatId: copilotChats.id, userId: copilotChats.userId }
  const [linked, marked] = await Promise.all([
    cleanupDb
      .select({ ...chat, meetingId: meetingChat.meetingId })
      .from(meetingChat)
      .innerJoin(copilotChats, eq(copilotChats.id, meetingChat.chatId))
      .where(inArray(meetingChat.meetingId, meetingIds)),
    cleanupDb
      .select({ ...chat, meetingId: mark })
      .from(copilotChats)
      .where(
        and(
          inArray(
            copilotChats.organizationId,
            cleanupDb
              .select({ id: meeting.organizationId })
              .from(meeting)
              .where(inArray(meeting.id, meetingIds))
          ),
          eq(copilotChats.type, 'meeting'),
          inArray(mark, meetingIds)
        )
      ),
  ])
  return [...new Map([...linked, ...marked].map((row) => [row.chatId, row])).values()]
}

/** One job's share of a run: what it has done, and when it must stop starting more. */
interface Sweep {
  deadline: number
  cleaned: number
  failed: number
}

const isOver = ({ deadline }: Sweep) => Date.now() >= deadline

/** One organization's, or one meeting's, trouble is logged and counted, and stops no other's. */
async function attempt(
  sweep: Sweep,
  subject: Record<string, string>,
  work: () => Promise<void>
): Promise<void> {
  try {
    await work()
  } catch (error) {
    sweep.failed++
    logger.error('Meeting cleanup failed', { ...subject, error: getErrorMessage(error) })
  }
}

async function sweepMeetings(
  sweep: Sweep,
  where: SQL | undefined,
  cleanPage: (meetingIds: string[]) => Promise<(meetingId: string) => Promise<boolean>>
): Promise<void> {
  let afterId = ''
  while (!isOver(sweep)) {
    const page = await cleanupDb
      .select({ id: meeting.id })
      .from(meeting)
      .where(and(where, gt(meeting.id, afterId)))
      .orderBy(asc(meeting.id))
      .limit(MEETING_PAGE_SIZE)
    if (page.length === 0) return
    const clean = await cleanPage(page.map(({ id }) => id))
    for (const { id } of page) {
      if (isOver(sweep)) return
      await attempt(sweep, { meetingId: id }, async () => {
        if (await clean(id)) sweep.cleaned++
      })
      afterId = id
    }
    if (page.length < MEETING_PAGE_SIZE) return
  }
}

/** Marks what is due in each of these organizations. */
async function markOrganizations(
  sweep: Sweep,
  where: SQL | undefined,
  dueBy: DueBy,
  mark: Partial<typeof meeting.$inferInsert>
): Promise<void> {
  const organizations = await cleanupDb
    .select({ id: organization.id })
    .from(organization)
    .where(where)
    .orderBy(asc(organization.id))
  for (const { id } of organizations) {
    if (isOver(sweep)) return
    await attempt(sweep, { organizationId: id }, async () => {
      let marked: number
      do {
        marked = await markDue(id, dueBy, mark)
      } while (marked === MEETING_PAGE_SIZE && !isOver(sweep))
    })
  }
}

const hasSpeakerTurns = () =>
  exists(
    cleanupDb
      .select({ name: meetingSpeakerTurn.name })
      .from(meetingSpeakerTurn)
      .where(eq(meetingSpeakerTurn.meetingId, meeting.id))
  )

async function expireTranscripts(sweep: Sweep): Promise<void> {
  /**
   * A version that knows nothing of passages, speaker names or speaker turns leaves them with the
   * lines gone.
   */
  await sweepMeetings(
    sweep,
    and(
      isNotNull(meeting.transcriptDeletedAt),
      or(
        exists(
          cleanupDb
            .select({ passage: meetingPassage.passage })
            .from(meetingPassage)
            .where(eq(meetingPassage.meetingId, meeting.id))
        ),
        exists(
          cleanupDb
            .select({ label: meetingSpeaker.label })
            .from(meetingSpeaker)
            .where(eq(meetingSpeaker.meetingId, meeting.id))
        ),
        hasSpeakerTurns()
      )
    ),
    async () => async (meetingId) => {
      await cleanupDb.delete(meetingPassage).where(eq(meetingPassage.meetingId, meetingId))
      await cleanupDb.delete(meetingSpeakerTurn).where(eq(meetingSpeakerTurn.meetingId, meetingId))
      await cleanupDb.delete(meetingSpeaker).where(eq(meetingSpeaker.meetingId, meetingId))
      return false
    }
  )
  /**
   * Who the meeting app showed speaking is kept only until the notes are written, which lets go of
   * it; a version that predates that, or a step that failed after the notes, leaves it here.
   */
  await sweepMeetings(
    sweep,
    and(sql`${meeting.status} IN ('ready', 'failed')`, hasSpeakerTurns()),
    async () => async (meetingId) => {
      await cleanupDb.delete(meetingSpeakerTurn).where(
        and(
          eq(meetingSpeakerTurn.meetingId, meetingId),
          exists(
            cleanupDb
              .select({ id: meeting.id })
              .from(meeting)
              .where(and(eq(meeting.id, meetingId), sql`${meeting.status} IN ('ready', 'failed')`))
          )
        )
      )
      return false
    }
  )
  await markOrganizations(
    sweep,
    sql`${organization.dataRetentionSettings} ->> 'meetingTranscriptRetentionHours' IS NOT NULL`,
    transcriptDue,
    { transcriptDeletedAt: new Date(), transcriptDeleting: true }
  )
  await sweepMeetings(
    sweep,
    eq(meeting.transcriptDeleting, true),
    async () => async (meetingId) => {
      await deleteTranscript(meetingId)
      return true
    }
  )
}

async function purgeMeetings(sweep: Sweep): Promise<void> {
  const withDeletedMeetings = cleanupDb
    .select({ id: meeting.organizationId })
    .from(meeting)
    .where(and(isNotNull(meeting.deletedAt), isNull(meeting.purgeStartedAt)))
  await markOrganizations(sweep, inArray(organization.id, withDeletedMeetings), purgeDue, {
    purgeStartedAt: new Date(),
  })
  await sweepMeetings(sweep, isNotNull(meeting.purgeStartedAt), async (meetingIds) => {
    const chats = await listMeetingChats(meetingIds)
    return (meetingId) =>
      purgeMeeting(
        meetingId,
        chats.filter((chat) => chat.meetingId === meetingId)
      )
  })
}

/**
 * Removes transcripts past their organization's retention and meetings deleted too long ago to be
 * restored. Each has `budgetMs` of its own to start work in, so a backlog of one never starves the
 * other, and the next run does what is left. Safe to overlap itself.
 */
export async function cleanUpMeetings(
  budgetMs: number
): Promise<{ expiredTranscripts: number; purgedMeetings: number; failed: number }> {
  const run = async (job: (sweep: Sweep) => Promise<void>) => {
    const sweep: Sweep = { deadline: Date.now() + budgetMs, cleaned: 0, failed: 0 }
    await attempt(sweep, { job: job.name }, () => job(sweep))
    return sweep
  }
  const expired = await run(expireTranscripts)
  const purged = await run(purgeMeetings)
  return {
    expiredTranscripts: expired.cleaned,
    purgedMeetings: purged.cleaned,
    failed: expired.failed + purged.failed,
  }
}
