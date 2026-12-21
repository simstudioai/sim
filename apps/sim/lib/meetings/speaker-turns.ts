import { meeting, meetingSegment, meetingSpeaker, meetingSpeakerTurn, user } from '@sim/db/schema'
import { and, count, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { acquireAdvisoryXactLock } from '@/lib/db/advisory-locks'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { MEETING_SPEAKER_TURNS_MAX } from '@/lib/meetings/constants'
import { nameVoices, type SpeakerTurn } from '@/lib/meetings/voice-names'

/**
 * Naming a meeting's voices reads all it was shown, so one naming waits for another to commit:
 * {@link assignAppNames} takes this. An upload that changes labels, names or turns takes it before
 * writing any of their rows, so that two uploads never wait on each other in opposite orders.
 */
export function holdNaming(tx: DbTransaction, meetingId: string): Promise<void> {
  return acquireAdvisoryXactLock(tx, 'meeting_speaker_names', `meeting-speaker-names:${meetingId}`)
}

/**
 * Keeps who the meeting app showed speaking, each turn once however often it is sent. Turns past
 * what one meeting keeps are dropped. The caller holds {@link holdNaming}.
 */
export async function storeSpeakerTurns(
  tx: DbTransaction,
  meetingId: string,
  turns: readonly SpeakerTurn[]
): Promise<void> {
  if (turns.length === 0) return
  const [{ kept }] = await tx
    .select({ kept: count() })
    .from(meetingSpeakerTurn)
    .where(eq(meetingSpeakerTurn.meetingId, meetingId))
  const room = MEETING_SPEAKER_TURNS_MAX - kept
  if (room <= 0) return
  await tx
    .insert(meetingSpeakerTurn)
    .values(turns.slice(0, room).map((turn) => ({ meetingId, ...turn })))
    .onConflictDoNothing()
}

/**
 * Names a meeting's voices after who the meeting app showed speaking, as their lines are labelled
 * now. Safe to call again whenever the labels change, as when the transcript is replaced: the same
 * lines and turns always give the same names. A voice the turns say nothing about keeps the name
 * it has; one they leave in doubt loses its app name. Does nothing once the turns are gone.
 */
export async function assignAppNames(tx: DbTransaction, meetingId: string): Promise<void> {
  await holdNaming(tx, meetingId)
  const turns = await tx
    .select({
      kind: meetingSpeakerTurn.kind,
      name: meetingSpeakerTurn.name,
      startMs: meetingSpeakerTurn.startMs,
      endMs: meetingSpeakerTurn.endMs,
    })
    .from(meetingSpeakerTurn)
    .where(eq(meetingSpeakerTurn.meetingId, meetingId))
  if (turns.length === 0) return

  const lines = await tx
    .select({
      track: meetingSegment.track,
      label: meetingSegment.speakerLabel,
      startMs: meetingSegment.startMs,
      endMs: meetingSegment.endMs,
    })
    .from(meetingSegment)
    .where(and(eq(meetingSegment.meetingId, meetingId), eq(meetingSegment.kind, 'speech')))
  const others = lines.flatMap(({ track, label, startMs, endMs }) =>
    track === 'others' && label !== null ? [{ label, startMs, endMs }] : []
  )
  const me = lines.filter(({ track }) => track === 'me')
  const [owner] = await tx
    .select({ name: user.name })
    .from(meeting)
    .innerJoin(user, eq(user.id, meeting.ownerUserId))
    .where(eq(meeting.id, meetingId))
  const names = nameVoices({ others, me, turns, ownerName: owner?.name ?? null })

  const named = [...names].flatMap(([label, name]) => (name === null ? [] : [{ label, name }]))
  const doubted = [...names].flatMap(([label, name]) => (name === null ? [label] : []))
  const now = new Date()
  if (named.length > 0) {
    await tx
      .insert(meetingSpeaker)
      .values(named.map(({ label, name }) => ({ meetingId, label, appName: name })))
      .onConflictDoUpdate({
        target: [meetingSpeaker.meetingId, meetingSpeaker.label],
        set: { appName: sql`excluded.app_name`, updatedAt: now },
        setWhere: sql`${meetingSpeaker.appName} IS DISTINCT FROM excluded.app_name`,
      })
  }
  if (doubted.length > 0) {
    const ofDoubted = and(
      eq(meetingSpeaker.meetingId, meetingId),
      inArray(meetingSpeaker.label, doubted),
      isNotNull(meetingSpeaker.appName)
    )
    // A voice with no other name has nothing left to be called.
    await tx
      .delete(meetingSpeaker)
      .where(and(ofDoubted, isNull(meetingSpeaker.inferredName), isNull(meetingSpeaker.ownerName)))
    await tx.update(meetingSpeaker).set({ appName: null, updatedAt: now }).where(ofDoubted)
  }
}

/** Lets go of who the meeting app showed speaking, once the names it gave are all it is for. */
export async function deleteSpeakerTurns(executor: DbOrTx, meetingIds: string[]): Promise<void> {
  if (meetingIds.length === 0) return
  await executor.delete(meetingSpeakerTurn).where(inArray(meetingSpeakerTurn.meetingId, meetingIds))
}
