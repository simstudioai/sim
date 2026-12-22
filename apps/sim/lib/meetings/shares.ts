import { db } from '@sim/db'
import { meeting, meetingShare, user } from '@sim/db/schema'
import { and, asc, eq, isNull } from 'drizzle-orm'
import { acquireSharedOrganizationMutationLock } from '@/lib/billing/organizations/membership'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import type { DbOrTx, DbTransaction } from '@/lib/db/types'
import {
  holdMembers,
  holdMembership,
  type MeetingActor,
  ownedMeetings,
} from '@/lib/meetings/access'
import { MeetingNotFoundError } from '@/lib/meetings/errors'
import { isActive } from '@/lib/meetings/recording'

const personColumns = {
  userId: user.id,
  name: user.name,
  email: user.email,
  image: user.image,
} as const

function selectOwnMeeting(executor: DbOrTx, actor: MeetingActor, meetingId: string) {
  return executor
    .select({ status: meeting.status, title: meeting.title })
    .from(meeting)
    .where(and(eq(meeting.id, meetingId), ownedMeetings(actor), isNull(meeting.deletedAt)))
}

function selectPeople(executor: DbOrTx, meetingId: string) {
  return executor
    .select(personColumns)
    .from(meetingShare)
    .innerJoin(user, eq(user.id, meetingShare.userId))
    .where(eq(meetingShare.meetingId, meetingId))
    .orderBy(asc(user.name), asc(user.id))
}

export async function listShares(actor: MeetingActor, meetingId: string) {
  const [own] = await selectOwnMeeting(db, actor, meetingId)
  if (!own) throw new MeetingNotFoundError()
  return selectPeople(db, meetingId)
}

/**
 * Gives people access, telling those who did not have it already. Memberships are held before the
 * meeting is locked, in the order leaving an organization takes them. Locking the meeting keeps a
 * resume or a returning Mac from restarting a recording that is being shared.
 */
export async function shareMeeting(
  actor: MeetingActor,
  { meetingId, userIds }: { meetingId: string; userIds: string[] },
  /** Runs in the transaction that gives the access, for each person who gains it. */
  onAdded: (tx: DbTransaction, userId: string) => Promise<void>
) {
  const recipients = [...new Set(userIds)]
  return db.transaction(async (tx) => {
    await acquireSharedOrganizationMutationLock(tx, actor.organizationId)
    await holdMembership(tx, actor)
    const members = await holdMembers(tx, actor.organizationId, recipients)
    const [own] = await selectOwnMeeting(tx, actor, meetingId).for('update')
    if (!own) throw new MeetingNotFoundError()
    if (recipients.includes(actor.userId))
      throw new OrchestrationError('validation', 'This meeting is already yours')
    if (members.length < recipients.length)
      throw new OrchestrationError(
        'validation',
        'You can only share a meeting with people in your organization who can use Meetings'
      )
    if (isActive(own))
      throw new OrchestrationError('conflict', 'Stop the recording before sharing the meeting')
    const added = await tx
      .insert(meetingShare)
      .values(recipients.map((userId) => ({ meetingId, userId })))
      .onConflictDoNothing()
      .returning({ userId: meetingShare.userId })
    for (const { userId } of added) await onAdded(tx, userId)
    const people = await selectPeople(tx, meetingId)
    const addedIds = new Set(added.map((share) => share.userId))
    return { people, added: people.filter((person) => addedIds.has(person.userId)) }
  })
}

/** Ends a person's access, telling whether they had it. */
export async function unshareMeeting(
  actor: MeetingActor,
  { meetingId, userId }: { meetingId: string; userId: string },
  /** Runs in the transaction that ends the access, if they had it. */
  onRemoved: (tx: DbTransaction) => Promise<void>
): Promise<boolean> {
  return db.transaction(async (tx) => {
    const [own] = await selectOwnMeeting(tx, actor, meetingId)
    if (!own) throw new MeetingNotFoundError()
    const removed = await tx
      .delete(meetingShare)
      .where(and(eq(meetingShare.meetingId, meetingId), eq(meetingShare.userId, userId)))
      .returning({ userId: meetingShare.userId })
    if (removed.length === 0) return false
    await onRemoved(tx)
    return true
  })
}

/** Someone the owner's meeting is shared with. */
export async function getSharedPerson(
  actor: MeetingActor,
  { meetingId, userId }: { meetingId: string; userId: string }
) {
  const person = (await listShares(actor, meetingId)).find((shared) => shared.userId === userId)
  if (!person) throw new OrchestrationError('not_found', 'This meeting is not shared with them')
  return person
}
