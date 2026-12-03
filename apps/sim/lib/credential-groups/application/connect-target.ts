import { AuditAction, AuditResourceType } from '@sim/audit'
import type { SessionPrincipal } from '@sim/auth/principal'
import { omit } from '@sim/utils/object'
import { defineOperation } from '@/lib/core/application'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import {
  authorizeOrganizationOperation,
  OrganizationMembershipNotFoundError,
} from '@/lib/core/application/organization-authorization'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { organizationAccountOperations } from '@/lib/credential-groups/application/organization-accounts'
import {
  type CredentialGroupConnectLinkTarget,
  issueCredentialGroupConnectLink,
  loadCredentialGroupConnectSubject,
} from '@/lib/credential-groups/connect-subject'
import { maskEnrollmentEmail } from '@/lib/credential-groups/email-mask'
import {
  OrganizationAccountsSetupRequiredError,
  requireOrganizationAccountsSetup,
} from '@/lib/credential-groups/organization-setup'
import {
  type CredentialGroupProvider,
  findCredentialGroupProviderFromProviderId,
} from '@/lib/credential-groups/providers'
import { isScopedCredentialGroupsAvailable } from '@/lib/credential-groups/scoped-availability'
import { defineAuthorizedCredentialUserUseCase } from '@/lib/credentials/application/authorized-user-use-case'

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
  /**
   * permission-group-exempt: as for `resolve`; a member's self-enrollment is held to the
   * Integrations capability by the same check the member self-enroll path uses.
   */
  start: defineOperation({
    id: 'credential_groups.connect.start',
    principalKinds: ['session'],
    capability: 'none',
  }),
} as const

/**
 * The keyword a connect URL's `return` query may carry. Workflows hold no Slack team or app ID,
 * so `slack` opens the Slack app through its generic deep link; nothing else read from the URL is
 * a return destination, so a crafted link cannot name one.
 */
const SLACK_RETURN_KEYWORD = 'slack'
const SLACK_APP_RETURN_URL = 'slack://open'

function resolveReturnUrl(raw: string | undefined): string | undefined {
  return raw === SLACK_RETURN_KEYWORD ? SLACK_APP_RETURN_URL : undefined
}

interface CredentialGroupConnectInput {
  publicId: string
  /** The credential provider ID the workflow asked for (e.g. `google-drive`). */
  provider: string
  optionId?: string
  /** Raw `return` query value; only the keyword `slack` is honored. */
  returnUrl?: string
}

interface StartCredentialGroupConnectInput extends CredentialGroupConnectInput {
  /**
   * Set only by the confirmation POST. Without it an organization member with no enrollment is
   * asked to confirm instead of enrolled, so a cross-site navigation enrolls nobody.
   */
  confirmSelfEnrollment?: boolean
}

/** A refusal the connect page explains; the same for {@link resolveCredentialGroupConnectTarget} and the start. */
type CredentialGroupConnectRefusal =
  | { kind: 'unavailable' }
  | { kind: 'not_invited'; organizationName: string; provider: CredentialGroupProvider }
  | { kind: 'wrong_account'; organizationName: string; maskedEmail: string }
  | { kind: 'revoked'; organizationName: string; provider: CredentialGroupProvider }
  | {
      kind: 'choose_option'
      organizationName: string
      provider: CredentialGroupProvider
      options: Array<{ id: string; label: string }>
    }

interface ConfirmSelfEnrollment {
  kind: 'confirm_self_enrollment'
  organizationName: string
  provider: CredentialGroupProvider
  optionId: string
}

/**
 * What the connect page does for the signed-in person. Every refusal that would reveal whether a
 * group exists, is enabled, or offers the provider is the same `unavailable`; the organization is
 * only named once the group is known to be active and to offer the provider, since the link holder
 * got the URL from that organization. `connect` means the person may connect now, which
 * {@link startCredentialGroupConnect} does.
 */
type CredentialGroupConnectTarget =
  | CredentialGroupConnectRefusal
  | ConfirmSelfEnrollment
  | {
      kind: 'connect'
      organizationName: string
      provider: CredentialGroupProvider
      optionId: string
    }

/** What starting a connection did: minted the person's focused link, or why it did not. */
type CredentialGroupConnectStart =
  | CredentialGroupConnectRefusal
  | ConfirmSelfEnrollment
  | {
      kind: 'ready'
      invitationToken: string
      optionId: string
      returnUrl?: string
      /** For the audit record; the page never shows these. */
      credentialGroupId: string
      enrollmentId: string
      created: boolean
      bound: boolean
    }

type ConnectDecision =
  | CredentialGroupConnectRefusal
  | (ConfirmSelfEnrollment & { credentialGroupId: string; organizationId: string })
  | {
      kind: 'connect'
      organizationName: string
      provider: CredentialGroupProvider
      optionId: string
      credentialGroupId: string
      enrollment: { id: string; bound: boolean }
    }

const UNAVAILABLE = { kind: 'unavailable' } as const

/**
 * Whether the member may enroll themselves, under the same checks as the member self-enroll path
 * (`organization_accounts.connect`): membership, the Integrations permission-group capability,
 * and an organization whose Connected accounts setup is complete.
 */
async function canSelfEnroll(
  principal: SessionPrincipal,
  organizationId: string,
  credentialGroupId: string
): Promise<boolean> {
  try {
    await authorizeOrganizationOperation(principal, organizationAccountOperations.connect, {
      organizationId,
    })
    await requireOrganizationAccountsSetup(organizationId, credentialGroupId)
    return true
  } catch (error) {
    if (
      error instanceof ForbiddenOperationError ||
      error instanceof OrganizationMembershipNotFoundError ||
      error instanceof OrganizationAccountsSetupRequiredError
    )
      return false
    throw error
  }
}

/**
 * Decides what the signed-in person may do with a connect URL. Reads only. The session is the
 * authority, not an earlier invitation: an unbound enrollment whose emailed link (or legacy
 * invitation column) expired, or that a workflow requested with no link at all, is still
 * connectable by the person at its email, because the link minted for it carries its own expiry.
 * An organization member with no enrollment who passes the member self-enroll checks is asked to
 * confirm; anyone else must already hold an enrollment bound to them or invited at their verified
 * email.
 */
async function decideConnectTarget(
  principal: SessionPrincipal,
  input: CredentialGroupConnectInput
): Promise<ConnectDecision> {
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
  if (!(await isScopedCredentialGroupsAvailable(resourceScopeFromOwner(group)))) return UNAVAILABLE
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
    return {
      kind: 'wrong_account',
      organizationName,
      maskedEmail: maskEnrollmentEmail(enrollment.email),
    }
  if (enrollment && (enrollment.status === 'revoked' || enrollment.revokedAt))
    return { kind: 'revoked', organizationName, provider }
  if (!enrollment) {
    if (!group.organizationId || !(await canSelfEnroll(principal, group.organizationId, group.id)))
      return { kind: 'not_invited', organizationName, provider }
  } else if (!enrollment.userId && group.organizationId) {
    /** Binding an invited person needs the organization's setup, as the invitation page does. */
    try {
      await requireOrganizationAccountsSetup(group.organizationId, group.id)
    } catch (error) {
      if (error instanceof OrganizationAccountsSetupRequiredError) return UNAVAILABLE
      throw error
    }
  }
  if (options.length > 1)
    return {
      kind: 'choose_option',
      organizationName,
      provider,
      options: options.map(({ id, label }) => ({ id, label })),
    }
  if (!enrollment) {
    if (!group.organizationId) return UNAVAILABLE
    return {
      kind: 'confirm_self_enrollment',
      organizationName,
      provider,
      optionId: option.id,
      credentialGroupId: group.id,
      organizationId: group.organizationId,
    }
  }
  return {
    kind: 'connect',
    organizationName,
    provider,
    optionId: option.id,
    credentialGroupId: group.id,
    enrollment: { id: enrollment.id, bound: Boolean(enrollment.userId) },
  }
}

/**
 * Tells the connect page what the signed-in person may do with a secret-free connect URL, without
 * changing anything: a page load, link unfurler, or prefetch that only resolves leaves no trace.
 */
export const resolveCredentialGroupConnectTarget = defineAuthorizedCredentialUserUseCase({
  operation: credentialGroupConnectOperations.resolve,
  async execute({
    principal,
    input,
  }: {
    principal: SessionPrincipal
    input: CredentialGroupConnectInput
  }): Promise<CredentialGroupConnectTarget> {
    const decision = await decideConnectTarget(principal, input)
    if (decision.kind === 'confirm_self_enrollment')
      return omit(decision, ['credentialGroupId', 'organizationId'])
    if (decision.kind === 'connect') return omit(decision, ['credentialGroupId', 'enrollment'])
    return decision
  },
})

/**
 * Mints the signed-in person's one-hour link focused on the single matching account option, after
 * deciding again what they may do. In one transaction it enrolls a member who confirmed
 * self-enrollment, binds the person to an enrollment invited at their email, and inserts the link,
 * so a revocation either lands first (and the person is told the connection is no longer needed)
 * or kills the new link. Creating or binding an enrollment is audited; minting a link for one
 * already bound is not, since the person can repeat it freely.
 */
export const startCredentialGroupConnect = defineAuthorizedCredentialUserUseCase({
  operation: credentialGroupConnectOperations.start,
  async execute({
    principal,
    input,
  }: {
    principal: SessionPrincipal
    input: StartCredentialGroupConnectInput
  }): Promise<CredentialGroupConnectStart> {
    const decision = await decideConnectTarget(principal, input)
    let target: CredentialGroupConnectLinkTarget
    if (decision.kind === 'connect') {
      target = { kind: 'enrollment', enrollmentId: decision.enrollment.id }
    } else if (decision.kind === 'confirm_self_enrollment') {
      if (!input.confirmSelfEnrollment)
        return omit(decision, ['credentialGroupId', 'organizationId'])
      target = { kind: 'self_enrollment' }
    } else {
      return decision
    }
    const issued = await issueCredentialGroupConnectLink({
      credentialGroupId: decision.credentialGroupId,
      userId: principal.userId,
      optionId: decision.optionId,
      target,
    })
    if (!issued.issued)
      return issued.reason === 'revoked'
        ? {
            kind: 'revoked',
            organizationName: decision.organizationName,
            provider: decision.provider,
          }
        : UNAVAILABLE
    const returnUrl = resolveReturnUrl(input.returnUrl)
    return {
      kind: 'ready',
      invitationToken: issued.token,
      optionId: decision.optionId,
      ...(returnUrl ? { returnUrl } : {}),
      credentialGroupId: decision.credentialGroupId,
      enrollmentId: issued.enrollmentId,
      created: issued.created,
      bound: issued.bound,
    }
  },
  projectAudit: ({ result }) =>
    result.kind === 'ready' && (result.created || result.bound)
      ? {
          workspaceId: null,
          action: AuditAction.CREDENTIAL_GROUP_UPDATED,
          resourceType: AuditResourceType.CREDENTIAL_GROUP,
          resourceId: result.credentialGroupId,
          description: result.created
            ? 'Enrolled themselves to connect an account'
            : 'Accepted a request to connect an account',
          metadata: {
            enrollmentId: result.enrollmentId,
            optionId: result.optionId,
            created: result.created,
            bound: result.bound,
          },
        }
      : [],
})
