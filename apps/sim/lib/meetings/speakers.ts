import { db } from '@sim/db'
import { meeting, meetingSegment, meetingSpeaker } from '@sim/db/schema'
import { and, asc, eq, exists, isNull, sql } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { type MeetingActor, ownedMeetings } from '@/lib/meetings/access'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { MeetingNotFoundError } from '@/lib/meetings/errors'

export interface SpeakerName {
  label: string
  name: string
}

export interface NamedSpeaker extends SpeakerName {
  source: 'inferred' | 'owner'
}

/** Keeps what speech-to-text last inferred each voice is called; an owner's name stays in front. */
export async function storeInferredNames(
  tx: DbTransaction,
  meetingId: string,
  names: SpeakerName[]
): Promise<void> {
  const latest = new Map(names.map(({ label, name }) => [label, name]))
  if (latest.size === 0) return
  const now = new Date()
  await tx
    .insert(meetingSpeaker)
    .values([...latest].map(([label, name]) => ({ meetingId, label, inferredName: name })))
    .onConflictDoUpdate({
      target: [meetingSpeaker.meetingId, meetingSpeaker.label],
      set: { inferredName: sql`excluded.inferred_name`, updatedAt: now },
      setWhere: sql`${meetingSpeaker.inferredName} IS DISTINCT FROM excluded.inferred_name`,
    })
}

/**
 * The owner names a voice in their own meeting, or with `name` null takes back the name they gave
 * it, which leaves the inferred one, if there is one. Only a voice its transcript, while kept, holds
 * is named.
 */
export async function nameSpeaker(
  actor: MeetingActor,
  { meetingId, label, name }: { meetingId: string; label: string; name: string | null }
): Promise<void> {
  await db.transaction(async (tx) => {
    const [own] = await tx
      .select({
        isHeard: exists(
          tx
            .select({ seq: meetingSegment.seq })
            .from(meetingSegment)
            .where(
              and(
                eq(meetingSegment.meetingId, meetingId),
                eq(meetingSegment.track, 'others'),
                eq(meetingSegment.speakerLabel, label)
              )
            )
        ).mapWith(Boolean),
      })
      .from(meeting)
      .where(
        and(
          eq(meeting.id, meetingId),
          ownedMeetings(actor),
          isNull(meeting.deletedAt),
          isNull(meeting.transcriptDeletedAt)
        )
      )
      .for('share')
    if (!own) throw new MeetingNotFoundError()
    if (!own.isHeard)
      throw new OrchestrationError('validation', 'This transcript has no such speaker')
    const speaker = and(eq(meetingSpeaker.meetingId, meetingId), eq(meetingSpeaker.label, label))
    if (name === null) {
      await tx.delete(meetingSpeaker).where(and(speaker, isNull(meetingSpeaker.inferredName)))
      await tx
        .update(meetingSpeaker)
        .set({ ownerName: null, updatedAt: new Date() })
        .where(speaker)
      return
    }
    await tx
      .insert(meetingSpeaker)
      .values({ meetingId, label, ownerName: name })
      .onConflictDoUpdate({
        target: [meetingSpeaker.meetingId, meetingSpeaker.label],
        set: { ownerName: name, updatedAt: new Date() },
      })
  })
}

/** What each named voice of a meeting is called, by label. */
export async function selectSpeakerNames(meetingId: string): Promise<NamedSpeaker[]> {
  const rows = await db
    .select({
      label: meetingSpeaker.label,
      ownerName: meetingSpeaker.ownerName,
      inferredName: meetingSpeaker.inferredName,
    })
    .from(meetingSpeaker)
    .where(eq(meetingSpeaker.meetingId, meetingId))
    .orderBy(asc(meetingSpeaker.label))
  return rows.flatMap(({ label, ownerName, inferredName }) => {
    if (ownerName !== null) return [{ label, name: ownerName, source: 'owner' as const }]
    return inferredName === null ? [] : [{ label, name: inferredName, source: 'inferred' as const }]
  })
}
