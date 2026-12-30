import { db } from '@sim/db'
import { meeting, meetingSegment, meetingSpeaker, user } from '@sim/db/schema'
import { and, asc, eq, exists, inArray, isNotNull, isNull, sql } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbTransaction } from '@/lib/db/types'
import { type MeetingActor, ownedMeetings } from '@/lib/meetings/access'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { speakerNameColumn } from '@/lib/meetings/lines'
import { comparable } from '@/lib/meetings/voice-names'

export interface SpeakerName {
  label: string
  name: string
}

/** `inferred` is any name the owner did not give: the meeting app's, or speech-to-text's. */
export interface NamedSpeaker extends SpeakerName {
  source: 'inferred' | 'owner'
}

/** The " (2)" speech-to-text adds to a name it gave a second voice. */
const REPEAT_MARK = /\s*\(\d+\)$/

/** The name of the person who recorded the meeting. */
export async function ownerNameOf(tx: DbTransaction, meetingId: string): Promise<string | null> {
  const [owner] = await tx
    .select({ name: user.name })
    .from(meeting)
    .innerJoin(user, eq(user.id, meeting.ownerUserId))
    .where(eq(meeting.id, meetingId))
  return owner?.name ?? null
}

/**
 * Keeps what speech-to-text last inferred each voice is called; the owner's name, and the one the
 * meeting app showed, stay in front. People call the owner by name, so speech-to-text often gives
 * that name to whoever they speak with: a name the owner goes by never names another voice. A name
 * given to two voices heard in one capture names neither, as speech-to-text could not tell which
 * it is; a resumed capture's new label for someone heard before may share their name.
 */
export async function storeInferredNames(
  tx: DbTransaction,
  meetingId: string,
  names: SpeakerName[]
): Promise<void> {
  if (names.length === 0) return
  const owner = await ownerNameOf(tx, meetingId)
  const ownersNames = new Set(
    owner ? [owner, ...owner.split(/\s+/)].map(comparable).filter(Boolean) : []
  )
  const named = new Map<string, string>()
  const rejected = new Set<string>()
  for (const { label, name } of names) {
    const bare = name.replace(REPEAT_MARK, '').trim()
    if (bare && !ownersNames.has(comparable(bare))) {
      named.set(label, bare)
      rejected.delete(label)
    } else {
      named.delete(label)
      rejected.add(label)
    }
  }
  const now = new Date()
  const ofMeeting = eq(meetingSpeaker.meetingId, meetingId)
  const unnamed = new Set(rejected)
  if (named.size > 0) {
    await tx
      .insert(meetingSpeaker)
      .values([...named].map(([label, name]) => ({ meetingId, label, inferredName: name })))
      .onConflictDoUpdate({
        target: [meetingSpeaker.meetingId, meetingSpeaker.label],
        set: { inferredName: sql`excluded.inferred_name`, updatedAt: now },
        setWhere: sql`${meetingSpeaker.inferredName} IS DISTINCT FROM excluded.inferred_name`,
      })
    const held = await tx
      .selectDistinct({
        label: meetingSpeaker.label,
        name: meetingSpeaker.inferredName,
        capture: meetingSegment.capture,
      })
      .from(meetingSpeaker)
      .innerJoin(
        meetingSegment,
        and(
          eq(meetingSegment.meetingId, meetingSpeaker.meetingId),
          eq(meetingSegment.track, 'others'),
          eq(meetingSegment.speakerLabel, meetingSpeaker.label)
        )
      )
      .where(and(ofMeeting, isNotNull(meetingSpeaker.inferredName)))
    const labelsByName = new Map<string, Set<string>>()
    for (const { label, name, capture } of held) {
      // A name this call takes away is no longer the voice's, so it shares nothing.
      if (name === null || rejected.has(label)) continue
      const key = `${capture}:${comparable(name)}`
      const labels = labelsByName.get(key) ?? new Set<string>()
      labels.add(label)
      labelsByName.set(key, labels)
    }
    for (const labels of labelsByName.values()) {
      if (labels.size > 1) for (const label of labels) unnamed.add(label)
    }
  }
  if (unnamed.size === 0) return
  const ofUnnamed = and(ofMeeting, inArray(meetingSpeaker.label, [...unnamed]))
  // A voice with no other name has nothing left to be called; a row must keep some name.
  await tx
    .delete(meetingSpeaker)
    .where(and(ofUnnamed, isNull(meetingSpeaker.appName), isNull(meetingSpeaker.ownerName)))
  await tx
    .update(meetingSpeaker)
    .set({ inferredName: null, updatedAt: now })
    .where(and(ofUnnamed, isNotNull(meetingSpeaker.inferredName)))
}

/**
 * The owner names a voice in their own meeting, or with `name` null takes back the name they gave
 * it, which leaves the meeting app's or the inferred one, if there is one. Only a voice its
 * transcript, while kept, holds is named.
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
      await tx
        .delete(meetingSpeaker)
        .where(and(speaker, isNull(meetingSpeaker.inferredName), isNull(meetingSpeaker.appName)))
      await tx.update(meetingSpeaker).set({ ownerName: null, updatedAt: new Date() }).where(speaker)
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
  return db
    .select({
      label: meetingSpeaker.label,
      name: sql<string>`${speakerNameColumn}`,
      source: sql<
        NamedSpeaker['source']
      >`CASE WHEN ${meetingSpeaker.ownerName} IS NULL THEN 'inferred' ELSE 'owner' END`,
    })
    .from(meetingSpeaker)
    .where(eq(meetingSpeaker.meetingId, meetingId))
    .orderBy(asc(meetingSpeaker.label))
}
