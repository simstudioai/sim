import { db, dbFor } from '@sim/db'
import {
  copilotChats,
  type DataRetentionSettings,
  meeting,
  meetingChat,
  meetingSegment,
  organization,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getErrorMessage } from '@sim/utils/errors'
import { and, asc, eq, gt, inArray, isNotNull, isNull, lt, type SQL, sql } from 'drizzle-orm'
import { purgeCutoff, transcriptCutoff } from '@/lib/meetings/retention'
import { deleteCopilotChat } from '@/lib/mothership/chat/deletion'

const logger = createLogger('MeetingCleanup')
const cleanupDb = dbFor('cleanup')

const MEETING_PAGE_SIZE = 100
const LINE_BATCH_SIZE = 1_000

interface CleanupTarget {
  id: string
  organizationId: string
  cutoff: Date
}

interface CleanupPass {
  /** The organizations with something this pass might remove. */
  organizations: SQL | undefined
  /** Null when the organization's settings keep everything. */
  cutoff(settings: DataRetentionSettings | null, now: Date): Date | null
  /** The meetings to remove something from, given the cutoff. */
  due(cutoff: Date): SQL | undefined
  clean(target: CleanupTarget): Promise<void>
}

interface MeetingCleanupResult {
  expiredTranscripts: number
  purgedMeetings: number
  failed: number
}

const isTranscriptDue = (cutoff: Date) =>
  and(isNull(meeting.transcriptDeletedAt), lt(meeting.startedAt, cutoff))
const isPurgeDue = (cutoff: Date) => lt(meeting.deletedAt, cutoff)

/** Deletes a transcript a batch at a time, so no statement holds many rows. */
async function deleteLines(meetingId: string): Promise<void> {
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

/**
 * The stamp comes last and only over an empty transcript, so a run that stops partway is taken up
 * again by the next. Readers are refused from the cutoff itself, and uploads once it is stamped.
 */
async function expireTranscript({ id, cutoff }: CleanupTarget): Promise<void> {
  await deleteLines(id)
  await cleanupDb.transaction(async (tx) => {
    const [due] = await tx
      .select({ id: meeting.id })
      .from(meeting)
      .where(and(eq(meeting.id, id), isTranscriptDue(cutoff)))
      .for('update')
    if (!due) return
    await tx.delete(meetingSegment).where(eq(meetingSegment.meetingId, id))
    await tx.update(meeting).set({ transcriptDeletedAt: new Date() }).where(eq(meeting.id, id))
  })
}

/**
 * Every chat about the meeting: each person's current one, and any they deleted before asking
 * again, which only its own mark still ties to the meeting.
 */
async function listMeetingChats({ id, organizationId }: CleanupTarget) {
  const columns = { chatId: copilotChats.id, userId: copilotChats.userId }
  const [linked, marked] = await Promise.all([
    cleanupDb
      .select(columns)
      .from(meetingChat)
      .innerJoin(copilotChats, eq(copilotChats.id, meetingChat.chatId))
      .where(eq(meetingChat.meetingId, id)),
    cleanupDb
      .select(columns)
      .from(copilotChats)
      .where(
        and(
          eq(copilotChats.organizationId, organizationId),
          sql`${copilotChats.config} -> 'meeting' ->> 'id' = ${id}`
        )
      ),
  ])
  return new Map([...linked, ...marked].map((chat) => [chat.chatId, chat])).values()
}

/** The meeting goes last, so a run that stops partway finds it, and what is left of it, again. */
async function purgeMeeting(target: CleanupTarget): Promise<void> {
  for (const chat of await listMeetingChats(target)) await deleteCopilotChat(chat)
  await deleteLines(target.id)
  await cleanupDb.delete(meeting).where(and(eq(meeting.id, target.id), isPurgeDue(target.cutoff)))
}

const EXPIRE_TRANSCRIPTS: CleanupPass = {
  organizations: sql`${organization.dataRetentionSettings} ->> 'meetingTranscriptRetentionHours' IS NOT NULL`,
  cutoff: transcriptCutoff,
  due: isTranscriptDue,
  clean: expireTranscript,
}

const PURGE_DELETED: CleanupPass = {
  organizations: inArray(
    organization.id,
    db.select({ id: meeting.organizationId }).from(meeting).where(isNotNull(meeting.deletedAt))
  ),
  cutoff: purgeCutoff,
  due: isPurgeDue,
  clean: purgeMeeting,
}

/** One meeting's, or one organization's, trouble is logged and counted, and stops no other's. */
async function runPass(pass: CleanupPass, deadline: number) {
  let cleaned = 0
  let failed = 0
  const attempt = async (work: () => Promise<void>, subject: Record<string, string>) => {
    try {
      await work()
    } catch (error) {
      failed++
      logger.error('Meeting cleanup failed', { ...subject, error: getErrorMessage(error) })
    }
  }

  const cleanOrganization = async (
    organizationId: string,
    settings: DataRetentionSettings | null
  ) => {
    const cutoff = pass.cutoff(settings, new Date())
    if (!cutoff) return
    let afterId = ''
    for (;;) {
      const page = await cleanupDb
        .select({ id: meeting.id })
        .from(meeting)
        .where(
          and(eq(meeting.organizationId, organizationId), pass.due(cutoff), gt(meeting.id, afterId))
        )
        .orderBy(asc(meeting.id))
        .limit(MEETING_PAGE_SIZE)
      for (const { id } of page) {
        if (Date.now() >= deadline) return
        await attempt(
          async () => {
            await pass.clean({ id, organizationId, cutoff })
            cleaned++
          },
          { organizationId, meetingId: id }
        )
        afterId = id
      }
      if (page.length < MEETING_PAGE_SIZE) return
    }
  }

  const organizations = await cleanupDb
    .select({ id: organization.id, settings: organization.dataRetentionSettings })
    .from(organization)
    .where(pass.organizations)
  for (const { id, settings } of organizations) {
    if (Date.now() >= deadline) break
    await attempt(() => cleanOrganization(id, settings), { organizationId: id })
  }
  return { cleaned, failed }
}

/**
 * Removes transcripts past their organization's retention and meetings deleted too long ago to be
 * restored. Stops starting work after `budgetMs`; what is left is done by the next run. Safe to
 * overlap itself.
 */
export async function cleanUpMeetings(budgetMs: number): Promise<MeetingCleanupResult> {
  const deadline = Date.now() + budgetMs
  const purged = await runPass(PURGE_DELETED, deadline)
  const expired = await runPass(EXPIRE_TRANSCRIPTS, deadline)
  return {
    expiredTranscripts: expired.cleaned,
    purgedMeetings: purged.cleaned,
    failed: purged.failed + expired.failed,
  }
}
