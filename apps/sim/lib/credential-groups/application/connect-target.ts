import type { SessionPrincipal } from '@sim/auth/principal'
import { defineOperation } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import {
  authenticatePublicCredentialGroupEnrollment,
  bindCredentialGroupEnrollmentUser,
  issueCredentialGroupConnectLink,
  loadCredentialGroupConnectSubject,
} from '@/lib/credential-groups/enrollments'
import {
  type CredentialGroupProvider,
  findCredentialGroupProviderFromProviderId,
} from '@/lib/credential-groups/providers'
import { parseCredentialGroupReturnUrl } from '@/lib/credential-groups/return-url'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { createViewerCredentialGroupEnrollment } from '@/lib/credential-groups/self-enrollment'
import { defineAuthorizedCredentialUserUseCase } from '@/lib/credentials/application/authorized-user-use-case'
import { getOrganizationSettingsAccess } from '@/lib/organizations/settings-access'

const credentialGroupConnectOperations = {
  /**
   * permission-group-exempt: the person connecting may be outside the organization; authority is
   * their own verified email or bound enrollment, never a workspace role.
   */
  resolve: defineOperation({
    id: 'credential_groups.connect.resolve',
    principalKinds: ['session'],
    capability: 'none',
  }),
} as const

/**
 * Where the `return` query of a connect URL may send the person once connected. The keyword
 * `slack` (what workflows put on the link, since they hold no Slack team or app id) opens the
 * Slack app through its generic deep link; anything else must be an allowlisted Slack URL, and an
 * invalid value is dropped rather than refused.
 */
const SLACK_APP_RETURN_URL = 'slack://open'

function resolveReturnUrl(raw: string | undefined): string | undefined {
  if (!raw) return undefined
  if (raw === 'slack') return SLACK_APP_RETURN_URL
  return parseCredentialGroupReturnUrl(raw)?.href
}

export interface ResolveCredentialGroupConnectTargetInput {
  publicId: string
  /** The credential provider ID the workflow asked for (e.g. `google-drive`). */
  provider: string
  optionId?: string
  /** Raw `return` query value: the keyword `slack` or an allowlisted Slack URL. */
  returnUrl?: string
}

/**
 * What the connect page does for the signed-in person. Every refusal that would reveal whether a
 * group exists, is enabled, or offers the provider is the same `unavailable`; the organization is
 * only named once the group is known to be active and to offer the provider, since the link holder
 * got the URL from that organization.
 */
export type CredentialGroupConnectTarget =
  | { kind: 'ready'; invitationToken: string; optionId: string; returnUrl?: string }
  | { kind: 'unavailable' }
  | { kind: 'not_invited'; organizationName: string; provider: CredentialGroupProvider }
  | { kind: 'wrong_account'; organizationName: string }
  | { kind: 'revoked'; organizationName: string; provider: CredentialGroupProvider }
  | {
      kind: 'choose_option'
      organizationName: string
      provider: CredentialGroupProvider
      options: Array<{ id: string; label: string }>
    }

const UNAVAILABLE = { kind: 'unavailable' } as const

/**
 * Resolves a secret-free connect URL to the signed-in person's own enrollment and, only then,
 * mints a one-hour link focused on the single matching account option. The session is the
 * authority, not an earlier invitation: an unbound enrollment whose emailed link (or legacy
 * invitation column) expired, or that a workflow requested with no link at all, is still
 * connectable by the person at its email, because the fresh link carries its own expiry. An organization member
 * with no enrollment is enrolled through the member self-enroll path; anyone else must already
 * hold an enrollment bound to them or invited at their verified email.
 */
export const resolveCredentialGroupConnectTarget = defineAuthorizedCredentialUserUseCase({
  operation: credentialGroupConnectOperations.resolve,
  async execute({
    principal,
    input,
  }: {
    principal: SessionPrincipal
    input: ResolveCredentialGroupConnectTargetInput
  }): Promise<CredentialGroupConnectTarget> {
    const subject = await loadCredentialGroupConnectSubject({
      publicId: input.publicId,
      userId: principal.userId,
    })
    if (subject && !subject.viewer.emailVerified)
      throw new OrchestrationError('forbidden', 'Verify your email address before connecting')
    if (!subject || subject.group.status !== 'active') return UNAVAILABLE
    const { group, enrollment } = subject
    const provider = findCredentialGroupProviderFromProviderId(input.provider)
    if (!provider) return UNAVAILABLE
    if (!(await isScopedCredentialGroupsAvailable(resourceScopeFromOwner(group))))
      return UNAVAILABLE
    const options = group.options.filter(
      (option) =>
        option.provider === provider &&
        option.status === 'active' &&
        (input.optionId === undefined || option.id === input.optionId)
    )
    const [option] = options
    if (!option) return UNAVAILABLE
    const { organizationName } = group

    if (enrollment?.userId && enrollment.userId !== principal.userId)
      return { kind: 'wrong_account', organizationName }
    if (enrollment && (enrollment.status === 'revoked' || enrollment.revokedAt))
      return { kind: 'revoked', organizationName, provider }
    if (
      !enrollment &&
      !(
        group.organizationId &&
        (await getOrganizationSettingsAccess(group.organizationId, principal.userId)).isMember
      )
    )
      return { kind: 'not_invited', organizationName, provider }
    if (options.length > 1)
      return {
        kind: 'choose_option',
        organizationName,
        provider,
        options: options.map(({ id, label }) => ({ id, label })),
      }

    let enrollmentId = enrollment?.id
    if (!enrollmentId) {
      const enrolled = await createViewerCredentialGroupEnrollment({
        ...(group.organizationId ? { organizationId: group.organizationId } : {}),
        credentialGroupId: group.id,
        userId: principal.userId,
      })
      enrollmentId = enrolled.enrollment.id
    }
    const invitationToken = await issueCredentialGroupConnectLink(enrollmentId, option.id)
    if (!invitationToken) return { kind: 'revoked', organizationName, provider }
    if (!enrollment?.userId) {
      const identity = await authenticatePublicCredentialGroupEnrollment(invitationToken)
      if (!identity) return UNAVAILABLE
      await bindCredentialGroupEnrollmentUser(identity, principal.userId)
    }
    const returnUrl = resolveReturnUrl(input.returnUrl)
    return {
      kind: 'ready',
      invitationToken,
      optionId: option.id,
      ...(returnUrl ? { returnUrl } : {}),
    }
  },
})
