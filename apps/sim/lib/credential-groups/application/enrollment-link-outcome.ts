import { normalizeEmail } from '@sim/utils/string'
import { findCredentialGroupEnrollmentLinkRecord } from '@/lib/credential-groups/enrollments'

/**
 * Why an invitation link did not open for a signed-in, verified person. Enrollment details are
 * only described to the person the enrollment belongs to; anyone else holding the link learns
 * just a masked form of the address it was sent to.
 */
export type CredentialGroupEnrollmentLinkOutcome =
  | { kind: 'unknown' }
  | { kind: 'wrong_account'; maskedEmail: string }
  | { kind: 'revoked'; organizationName: string }
  | { kind: 'paused'; organizationName: string }
  | {
      kind: 'needs_new_link'
      reason: 'expired' | 'delivery_failed' | 'link_revoked'
      organizationName: string
      inviterName: string | null
    }
  | { kind: 'unavailable' }

interface ExplainCredentialGroupEnrollmentLinkParams {
  invitationToken: string
  user: { id: string; email: string }
}

/** Masks an address as `b***@example.com` so a forwarded link never reveals who it was for. */
export function maskEnrollmentEmail(email: string): string {
  const at = email.lastIndexOf('@')
  if (at < 1) return '***'
  return `${email[0]}***${email.slice(at)}`
}

/** Explains a link that failed to open, for the page that shows the person what to do next. */
export async function explainCredentialGroupEnrollmentLink({
  invitationToken,
  user,
}: ExplainCredentialGroupEnrollmentLinkParams): Promise<CredentialGroupEnrollmentLinkOutcome> {
  const record = await findCredentialGroupEnrollmentLinkRecord(invitationToken)
  if (!record) return { kind: 'unknown' }

  const belongsToUser = record.userId
    ? record.userId === user.id
    : normalizeEmail(user.email) === record.email
  if (!belongsToUser)
    return { kind: 'wrong_account', maskedEmail: maskEnrollmentEmail(record.email) }

  const { organizationName } = record
  if (record.revoked) return { kind: 'revoked', organizationName }
  if (!record.groupActive) return { kind: 'paused', organizationName }
  if (record.linkRevoked)
    return {
      kind: 'needs_new_link',
      reason: 'link_revoked',
      organizationName,
      inviterName: record.inviterName,
    }
  if (record.status === 'delivery_failed')
    return {
      kind: 'needs_new_link',
      reason: 'delivery_failed',
      organizationName,
      inviterName: record.inviterName,
    }
  if (record.expired)
    return {
      kind: 'needs_new_link',
      reason: 'expired',
      organizationName,
      inviterName: record.inviterName,
    }
  return { kind: 'unavailable' }
}
