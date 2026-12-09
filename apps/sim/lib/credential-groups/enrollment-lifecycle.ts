import type { credentialGroupEnrollment } from '@sim/db/schema'
import { generateId } from '@sim/utils/id'
import { DAY_MS } from '@/lib/credential-groups/limits'

/**
 * Pure rules about one enrollment row: how long an unbound request waits for its person, when it
 * counts as revoked or expired, and the values a link-less enrollment is created with.
 */

type EnrollmentRow = typeof credentialGroupEnrollment.$inferSelect

/**
 * How long an unbound enrollment (an admin's invitation or a workflow's request) waits for its
 * person, and how long an emailed link lives. A reminder or a repeat request renews it.
 */
export const INVITATION_TTL_MS = 7 * DAY_MS

/** When an unbound request issued or renewed at `now` stops waiting for its person. */
export function requestExpiresAt(now: Date): Date {
  return new Date(now.getTime() + INVITATION_TTL_MS)
}

/**
 * Insert values for an enrollment created without an emailed link (member self-enrollment, the
 * connect page, or a workflow's connection request). It waits for its person as long as an
 * emailed invitation would.
 */
export function unissuedEnrollmentValues(input: {
  credentialGroupId: string
  email: string
  now: Date
}) {
  return {
    id: generateId(),
    credentialGroupId: input.credentialGroupId,
    email: input.email,
    status: 'invited',
    invitationExpiresAt: requestExpiresAt(input.now),
    invitedAt: input.now,
    createdBy: null,
    createdAt: input.now,
    updatedAt: input.now,
  } satisfies typeof credentialGroupEnrollment.$inferInsert
}

/** Whether an admin revoked the enrollment; a revocation sets the status (and `revoked_at`). */
export function isEnrollmentRevoked(enrollment: Pick<EnrollmentRow, 'status'>): boolean {
  return enrollment.status === 'revoked'
}

/**
 * Whether an enrollment is a request nobody answered in time: unbound, not revoked, and past
 * `invitation_expires_at`. A bound enrollment never expires. The connect page refuses an expired
 * request and People labels it Expired, both through this one rule.
 */
export function isEnrollmentRequestExpired(
  enrollment: Pick<EnrollmentRow, 'userId' | 'status' | 'invitationExpiresAt'>,
  now = new Date()
): boolean {
  return (
    enrollment.userId === null &&
    !isEnrollmentRevoked(enrollment) &&
    enrollment.invitationExpiresAt.getTime() <= now.getTime()
  )
}
