import type { credentialGroupEnrollment } from '@sim/db/schema'
import { sha256Hex } from '@sim/security/hash'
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

const UNISSUED_INVITATION_PREFIX = 'unissued:'

/**
 * A value for the legacy `invitation_token_hash` column of an enrollment created without an
 * emailed link. It contains a character no hex digest does, so no token ever hashes to it: the
 * legacy branch of the link lookup never matches it and link adoption skips it. It is unique and
 * 64 characters long, as the column requires.
 */
export function createUnissuedInvitationTokenHash(): string {
  return `${UNISSUED_INVITATION_PREFIX}${sha256Hex(generateId()).slice(UNISSUED_INVITATION_PREFIX.length)}`
}

export function isUnissuedInvitationTokenHash(value: string): boolean {
  return value.startsWith(UNISSUED_INVITATION_PREFIX)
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
    invitationTokenHash: createUnissuedInvitationTokenHash(),
    invitationExpiresAt: new Date(input.now.getTime() + INVITATION_TTL_MS),
    invitedAt: input.now,
    createdBy: null,
    createdAt: input.now,
    updatedAt: input.now,
  } satisfies typeof credentialGroupEnrollment.$inferInsert
}

/**
 * Whether an admin revoked the enrollment. Status is authoritative while an app that revokes by
 * status alone may still be deployed, so either marker counts.
 */
export function isEnrollmentRevoked(
  enrollment: Pick<EnrollmentRow, 'status' | 'revokedAt'>
): boolean {
  return enrollment.status === 'revoked' || enrollment.revokedAt !== null
}

/**
 * Whether an enrollment is a request nobody answered in time: unbound, not revoked, and past
 * `invitation_expires_at`. A bound enrollment never expires. The connect page refuses an expired
 * request and People labels it Expired, both through this one rule.
 */
export function isEnrollmentRequestExpired(
  enrollment: Pick<EnrollmentRow, 'userId' | 'status' | 'revokedAt' | 'invitationExpiresAt'>,
  now = new Date()
): boolean {
  return (
    enrollment.userId === null &&
    !isEnrollmentRevoked(enrollment) &&
    enrollment.invitationExpiresAt.getTime() <= now.getTime()
  )
}
