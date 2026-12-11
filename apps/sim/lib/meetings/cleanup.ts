import { db, dbFor } from '@sim/db'
import {
  copilotChats,
  type DataRetentionSettings,
  meeting,
  meetingChat,
  meetingPassage,
  meetingSegment,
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
import type { DbTransaction } from '@/lib/db/types'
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

interface LockedMeeting {
  startedAt: Date
  deletedAt: Date | null
  ownerLeftAt: Date | null
  settings: DataRetentionSettings | null
}

function isTranscriptDue({ startedAt, settings }: LockedMeeting): boolean {
  const cutoff = transcriptCutoff(settings)
  return cutoff !== null && startedAt < cutoff
}

function isPurgeDue({ deletedAt, ownerLeftAt, settings }: LockedMeeting): boolean {
  if (ownerLeftAt) return ownerLeftAt < departedCutoff()
  const cutoff = purgeCutoff(settings)
  return deletedAt !== null && cutoff !== null && deletedAt < cutoff
}

/**
 * Does one irreversible step with the meeting locked, so nothing can change it first, and only if
 * the organization's settings, as they are now, still call for it. Null when they do not.
 */
async function whileDue<T>(
  meetingId: string,
  isDue: (locked: LockedMeeting) => boolean,
  step: (tx: DbTransaction) => Promise<T>
): Promise<{ result: T } | null> {
  return cleanupDb.transaction(async (tx) => {
    const [row] = await tx
      .select({
        organizationId: meeting.organizationId,
        startedAt: meeting.startedAt,
        deletedAt: meeting.deletedAt,
        ownerLeftAt: meeting.ownerLeftAt,
      })
      .from(meeting)
      .where(eq(meeting.id, meetingId))
      .for('update')
    if (!row) return null
    const [owner] = await tx
      .select({ settings: organization.dataRetentionSettings })
      .from(organization)
      .where(eq(organization.id, row.organizationId))
    if (!owner || !isDue({ ...row, settings: owner.settings })) return null
    return { result: await step(tx) }
  })
}

/** Hides a transcript from every reader and refuses it new lines. Nothing takes this back. */
async function withdrawTranscript(tx: DbTransaction, meetingId: string): Promise<void> {
  await tx
    .update(meeting)
    .set({ transcriptDeletedAt: new Date(), transcriptDeleting: true })
    .where(and(eq(meeting.id, meetingId), isNull(meeting.transcriptDeletedAt)))
}

/** Deletes a withdrawn transcript. A run that is cut short is taken up by the next one. */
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
    if (deleted.count < LINE_BATCH_SIZE) return
  }
}

async function expireTranscript(meetingId: string): Promise<boolean> {
  const withdrawn = await whileDue(meetingId, isTranscriptDue, (tx) =>
    withdrawTranscript(tx, meetingId)
  )
  if (!withdrawn) return false
  await deleteTranscript(meetingId)
  return true
}

/** The meeting goes last, so a run that stops partway finds it, and what is left of it, again. */
async function purgeMeeting(meetingId: string, chats: MeetingChat[]): Promise<boolean> {
  const step = <T>(work: (tx: DbTransaction) => Promise<T>) => whileDue(meetingId, isPurgeDue, work)
  for (const chat of chats) {
    const removed = await step((tx) => deleteCopilotChatTx(tx, chat))
    if (!removed) return false
    if (removed.result) deliverRunStops(removed.result.stoppedRuns)
  }
  if (!(await step((tx) => withdrawTranscript(tx, meetingId)))) return false
  await deleteLines(meetingId)
  return (await step((tx) => tx.delete(meeting).where(eq(meeting.id, meetingId)))) !== null
}

/**
 * Every chat about these meetings: each person's current one, and any they deleted before asking
 * again, which only its own mark still ties to the meeting.
 */
async function listMeetingChats(
  organizationId: string,
  meetingIds: string[]
): Promise<MeetingChat[]> {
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
          eq(copilotChats.organizationId, organizationId),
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

async function sweepOrganizations(
  sweep: Sweep,
  where: SQL | undefined,
  clean: (organizationId: string, settings: DataRetentionSettings | null) => Promise<void>
): Promise<void> {
  const organizations = await cleanupDb
    .select({ id: organization.id, settings: organization.dataRetentionSettings })
    .from(organization)
    .where(where)
    .orderBy(asc(organization.id))
  for (const { id, settings } of organizations) {
    if (isOver(sweep)) return
    await attempt(sweep, { organizationId: id }, () => clean(id, settings))
  }
}

async function expireTranscripts(sweep: Sweep): Promise<void> {
  /** A version that knows nothing of passages leaves them when it deletes the lines. */
  await sweepMeetings(
    sweep,
    and(
      isNotNull(meeting.transcriptDeletedAt),
      exists(
        cleanupDb
          .select({ passage: meetingPassage.passage })
          .from(meetingPassage)
          .where(eq(meetingPassage.meetingId, meeting.id))
      )
    ),
    async () => async (meetingId) => {
      await cleanupDb.delete(meetingPassage).where(eq(meetingPassage.meetingId, meetingId))
      return false
    }
  )
  await sweepMeetings(
    sweep,
    eq(meeting.transcriptDeleting, true),
    async () => async (meetingId) => {
      await deleteTranscript(meetingId)
      return true
    }
  )
  await sweepOrganizations(
    sweep,
    sql`${organization.dataRetentionSettings} ->> 'meetingTranscriptRetentionHours' IS NOT NULL`,
    async (organizationId, settings) => {
      const cutoff = transcriptCutoff(settings)
      if (!cutoff) return
      const due = and(
        eq(meeting.organizationId, organizationId),
        isNull(meeting.transcriptDeletedAt),
        lt(meeting.startedAt, cutoff)
      )
      await sweepMeetings(sweep, due, async () => expireTranscript)
    }
  )
}

async function purgeMeetings(sweep: Sweep): Promise<void> {
  const withDeletedMeetings = db
    .select({ id: meeting.organizationId })
    .from(meeting)
    .where(isNotNull(meeting.deletedAt))
  await sweepOrganizations(
    sweep,
    inArray(organization.id, withDeletedMeetings),
    async (organizationId, settings) => {
      const cutoff = purgeCutoff(settings)
      const due = and(
        eq(meeting.organizationId, organizationId),
        or(
          lt(meeting.ownerLeftAt, departedCutoff()),
          cutoff ? and(isNull(meeting.ownerLeftAt), lt(meeting.deletedAt, cutoff)) : undefined
        )
      )
      await sweepMeetings(sweep, due, async (meetingIds) => {
        const chats = await listMeetingChats(organizationId, meetingIds)
        return (meetingId) =>
          purgeMeeting(
            meetingId,
            chats.filter((chat) => chat.meetingId === meetingId)
          )
      })
    }
  )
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
