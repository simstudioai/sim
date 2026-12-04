import type { SessionPrincipal } from '@sim/auth/principal'
import { normalizeEmail } from '@sim/utils/string'
import { defineOperation } from '@/lib/core/application'
import { maskEnrollmentEmail } from '@/lib/credential-groups/email-mask'
import { loadCredentialGroupViewer } from '@/lib/credential-groups/enrollments'
import { findCredentialGroupEnrollmentLinkRecord } from '@/lib/credential-groups/links'
import {
  getCredentialGroupProviderId,
  isCredentialGroupProvider,
} from '@/lib/credential-groups/providers'
import { isCredentialGroupEmailVerified } from '@/lib/credential-groups/verified-email'
import { defineAuthorizedCredentialUserUseCase } from '@/lib/credentials/application/authorized-user-use-case'

const credentialGroupEnrollmentLinkOperations = {
  /**
   * permission-group-exempt: the person holding the link may be outside the organization; what
   * they learn is limited to their own enrollment, matched by their verified email or binding.
   */
  explain: defineOperation({
    id: 'credential_groups.enrollment_link.explain',
    principalKinds: ['session'],
    capability: 'none',
  }),
} as const

/**
 * Why an invitation link did not open for a signed-in, verified person; anyone unverified learns
 * only `unknown`. Enrollment details are only described to the person the enrollment belongs to;
 * anyone else holding the link learns just a masked form of the address it was sent to. `reopen` is an expired connect-page link:
 * the person starts again from the connect URL, which mints a fresh one.
 */
export type CredentialGroupEnrollmentLinkOutcome =
  | { kind: 'unknown' }
  | { kind: 'wrong_account'; maskedEmail: string }
  | { kind: 'revoked'; organizationName: string }
  | { kind: 'paused'; organizationName: string }
  | {
      kind: 'reopen'
      organizationName: string
      connect: { publicId: string; provider: string; optionId: string }
    }
  | {
      kind: 'needs_new_link'
      reason: 'expired' | 'link_revoked'
      organizationName: string
      inviterName: string | null
    }
  | { kind: 'unavailable' }

/**
 * Explains a link that failed to open, for the page that shows the person what to do next. Reads
 * only, and only about the enrollment the link names. A `delivery_failed` enrollment is not an
 * outcome: it does not keep a live link from opening, so a link that failed is explained by
 * what did stop it.
 */
export const explainCredentialGroupEnrollmentLink = defineAuthorizedCredentialUserUseCase({
  operation: credentialGroupEnrollmentLinkOperations.explain,
  async execute({
    principal,
    input,
  }: {
    principal: SessionPrincipal
    input: { invitationToken: string }
  }): Promise<CredentialGroupEnrollmentLinkOutcome> {
    const [record, viewer] = await Promise.all([
      findCredentialGroupEnrollmentLinkRecord(input.invitationToken),
      loadCredentialGroupViewer(principal.userId),
    ])
    if (!record || !viewer || !isCredentialGroupEmailVerified(viewer)) return { kind: 'unknown' }

    const belongsToUser = record.userId
      ? record.userId === principal.userId
      : normalizeEmail(viewer.email) === record.email
    if (!belongsToUser)
      return { kind: 'wrong_account', maskedEmail: maskEnrollmentEmail(record.email) }

    const { organizationName, inviterName } = record
    if (record.revoked) return { kind: 'revoked', organizationName }
    if (!record.groupActive) return { kind: 'paused', organizationName }
    if (record.linkRevoked)
      return { kind: 'needs_new_link', reason: 'link_revoked', organizationName, inviterName }
    if (!record.expired) return { kind: 'unavailable' }
    const focusOption = record.focus?.option
    if (
      record.purpose === 'connect' &&
      record.focus &&
      focusOption?.status === 'active' &&
      isCredentialGroupProvider(focusOption.provider)
    )
      return {
        kind: 'reopen',
        organizationName,
        connect: {
          publicId: record.focus.publicId,
          provider: getCredentialGroupProviderId(focusOption.provider),
          optionId: focusOption.id,
        },
      }
    return { kind: 'needs_new_link', reason: 'expired', organizationName, inviterName }
  },
})
