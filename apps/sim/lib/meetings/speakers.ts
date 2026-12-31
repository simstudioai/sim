import { db } from '@sim/db'
import { meeting, meetingSegment, meetingSpeaker, user } from '@sim/db/schema'
import {
  and,
  asc,
  eq,
  exists,
  inArray,
  isNotNull,
  isNull,
  notInArray,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import { type MeetingActor, ownedMeetings } from '@/lib/meetings/access'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { speakerNameColumn } from '@/lib/meetings/lines'
import { nameKey, namesGoneBy } from '@/lib/meetings/voice-names'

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

function upsertInferredNames(
  tx: DbTransaction,
  meetingId: string,
  names: SpeakerName[],
  now: Date
) {
  return tx
    .insert(meetingSpeaker)
    .values(names.map(({ label, name }) => ({ meetingId, label, inferredName: name })))
    .onConflictDoUpdate({
      target: [meetingSpeaker.meetingId, meetingSpeaker.label],
      set: { inferredName: sql`excluded.inferred_name`, updatedAt: now },
      setWhere: sql`${meetingSpeaker.inferredName} IS DISTINCT FROM excluded.inferred_name`,
    })
}

/**
 * Takes the inferred name from the voices `where` picks; one with no name the owner or the meeting
 * app gave goes.
 */
export async function forgetInferredNames(tx: DbTransaction, where: SQL | undefined, now: Date) {
  // A voice with no other name has nothing left to be called; a row must keep some name.
  await tx
    .delete(meetingSpeaker)
    .where(and(where, isNull(meetingSpeaker.appName), isNull(meetingSpeaker.ownerName)))
  await tx
    .update(meetingSpeaker)
    .set({ inferredName: null, updatedAt: now })
    .where(and(where, isNotNull(meetingSpeaker.inferredName)))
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
  const ownersNames = owner ? namesGoneBy(owner) : new Set<string>()
  const named = new Map<string, string>()
  const rejected = new Set<string>()
  for (const { label, name } of names) {
    const bare = name.replace(REPEAT_MARK, '').trim()
    const key = nameKey(bare)
    if (key && !ownersNames.has(key)) {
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
    await upsertInferredNames(
      tx,
      meetingId,
      [...named].map(([label, name]) => ({ label, name })),
      now
    )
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
      const key = `${capture}:${nameKey(name)}`
      const labels = labelsByName.get(key) ?? new Set<string>()
      labels.add(label)
      labelsByName.set(key, labels)
    }
    for (const labels of labelsByName.values()) {
      if (labels.size > 1) for (const label of labels) unnamed.add(label)
    }
  }
  if (unnamed.size === 0) return
  await forgetInferredNames(tx, and(ofMeeting, inArray(meetingSpeaker.label, [...unnamed])), now)
}

/** The names the owner or the meeting app gave the meeting's voices, which nothing inferred replaces. */
export function selectGivenNames(executor: DbOrTx, meetingId: string): Promise<SpeakerName[]> {
  return executor
    .select({
      label: meetingSpeaker.label,
      name: sql<string>`coalesce(${meetingSpeaker.ownerName}, ${meetingSpeaker.appName})`,
    })
    .from(meetingSpeaker)
    .where(
      and(
        eq(meetingSpeaker.meetingId, meetingId),
        or(isNotNull(meetingSpeaker.ownerName), isNotNull(meetingSpeaker.appName))
      )
    )
}

/**
 * Makes `names` every name inferred for the meeting's voices: those speech-to-text guessed during
 * the call go. The owner's name and the meeting app's stay as they are, and in front; one given
 * since `names` were worked out wins over a name for its voice, or the same name for another.
 */
export async function replaceInferredNames(
  tx: DbTransaction,
  meetingId: string,
  names: SpeakerName[]
): Promise<void> {
  const given = await selectGivenNames(tx, meetingId)
  const givenLabels = new Set(given.map(({ label }) => label))
  const taken = new Set(given.flatMap(({ name }) => [...namesGoneBy(name)]))
  const kept = names.filter(
    ({ label, name }) => !givenLabels.has(label) && !taken.has(nameKey(name))
  )
  const now = new Date()
  const named = kept.map(({ label }) => label)
  await forgetInferredNames(
    tx,
    and(
      eq(meetingSpeaker.meetingId, meetingId),
      named.length > 0 ? notInArray(meetingSpeaker.label, named) : undefined
    ),
    now
  )
  if (kept.length > 0) await upsertInferredNames(tx, meetingId, kept, now)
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
