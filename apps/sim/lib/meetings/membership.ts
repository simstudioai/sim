import { meeting, meetingShare } from '@sim/db/schema'
import { and, eq, inArray, isNull } from 'drizzle-orm'
import type { DbTransaction } from '@/lib/db/types'
import { endRecordingOnLeaving } from '@/lib/meetings/recording'

/**
 * What leaving an organization does to a person's meetings there: theirs are deleted, and nobody's
 * stays shared with them. Runs in the transaction that ends the membership, so coming back later
 * restores no access.
 */
export async function removeMemberMeetings(
  tx: DbTransaction,
  { organizationId, userId }: { organizationId: string; userId: string }
): Promise<void> {
  const inOrganization = eq(meeting.organizationId, organizationId)
  await tx
    .delete(meetingShare)
    .where(
      and(
        eq(meetingShare.userId, userId),
        inArray(
          meetingShare.meetingId,
          tx.select({ id: meeting.id }).from(meeting).where(inOrganization)
        )
      )
    )
  const now = new Date()
  await endRecordingOnLeaving(tx, { organizationId, userId }, now)
  await tx
    .update(meeting)
    .set({ deletedAt: now, updatedAt: now })
    .where(and(inOrganization, eq(meeting.ownerUserId, userId), isNull(meeting.deletedAt)))
}
