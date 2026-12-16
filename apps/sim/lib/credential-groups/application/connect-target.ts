import { AuditAction, AuditResourceType } from '@sim/audit'
import type { SessionPrincipal } from '@sim/auth/principal'
import { defineOperation, type OperationUseCase } from '@/lib/core/application'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import {
  authorizeOrganizationOperation,
  OrganizationMembershipNotFoundError,
} from '@/lib/core/application/organization-authorization'
import { resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { organizationAccountOperations } from '@/lib/credential-groups/application/organization-accounts'
import { connectRequestHandleMatches } from '@/lib/credential-groups/connect-request-handle'
import {
  type CredentialGroupConnectLinkTarget,
  findConnectConnectionStatus,
  issueCredentialGroupConnectLink,
  loadCredentialGroupConnectSubject,
} from '@/lib/credential-groups/connect-subject'
import { maskEnrollmentEmail } from '@/lib/credential-groups/email-mask'
import {
  isEnrollmentRequestExpired,
  isEnrollmentRevoked,
} from '@/lib/credential-groups/enrollment-lifecycle'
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
import type { DbTransaction } from '@/lib/db/types'

/**
 * Opening and starting a connect URL. A member's self-enrollment is held to the Integrations
 * capability by the check the member self-enroll path uses.
 */
const credentialGroupConnectOperations = {
  /**
   * permission-group-exempt: the person connecting may be outside the organization; authority is
   * their own verified email or bound enrollment, never a workspace role.
   */
  open: defineOperation({
    id: 'credential_groups.connect.open',
    principalKinds: ['session'],
    capability: 'none',
  }),
  /** permission-group-exempt: as `open`, the person's own verified email or bound enrollment. */
  start: defineOperation({
    id: 'credential_groups.connect.start',
    principalKinds: ['session'],
    capability: 'none',
  }),
} as const

interface CredentialGroupConnectInput {
  publicId: string
  /** The credential provider ID the workflow asked for (e.g. `google-drive`). */
  provider: string
  optionId?: string
  /** The connect URL's `for` handle, when it was built for one person's email. */
  requestHandle?: string
}

/**
 * Why the connect page cannot start a connection for the signed-in person. Every refusal that
 * would reveal whether a group exists, is enabled, or offers the provider is the same
 * `unavailable`; the organization is only named once the group is known to be active and to
 * offer the provider, since the link holder got the URL from that organization. The address a
 * person-specific link was made for is never revealed.
 */
type CredentialGroupConnectRefusal =
  | { kind: 'unavailable' }
  | { kind: 'verify_email' }
  | { kind: 'different_email' }
  | { kind: 'not_invited'; organizationName: string; provider: CredentialGroupProvider }
  | { kind: 'wrong_account'; organizationName: string; maskedEmail: string }
  | { kind: 'revoked'; organizationName: string; provider: CredentialGroupProvider }
  | { kind: 'expired'; organizationName: string; provider: CredentialGroupProvider }
  | {
      kind: 'choose_option'
      organizationName: string
      provider: CredentialGroupProvider
      options: Array<{ id: string; label: string }>
    }

interface ConnectOffer {
  /**
   * `ready_to_connect`: the person holds an enrollment, which the POST binds.
   * `confirm_self_enrollment`: an organization member with none, whom the POST enrolls, or whose
   * own request expired, which the POST renews.
   */
  kind: 'ready_to_connect' | 'confirm_self_enrollment'
  organizationName: string
  provider: CredentialGroupProvider
  optionId: string
}

/** The person's enrollment already holds a live connection for the option; nothing to start. */
interface AlreadyConnected {
  kind: 'already_connected'
  organizationName: string
  provider: CredentialGroupProvider
}

/** A connection the page offers to start. */
interface ConnectConfirmOffer extends ConnectOffer {
  /** The person's account for the option stopped working. */
  reconnect: boolean
}

/** What the connect page shows a signed-in person. */
type CredentialGroupConnectOutcome =
  | CredentialGroupConnectRefusal
  | ConnectConfirmOffer
  | AlreadyConnected

type ConnectDecision =
  | CredentialGroupConnectRefusal
  | (ConnectOffer & { credentialGroupId: string; target: CredentialGroupConnectLinkTarget })

const UNAVAILABLE = { kind: 'unavailable' } as const

/**
 * Whether the member may enroll themselves, under the same checks as the member self-enroll path
 * (`organization_accounts.connect`): membership, the Integrations permission-group capability,
 * and an organization whose Connected accounts setup is complete. Given a transaction, it reads
 * through it and holds the membership row until it ends, so a removal cannot commit in between.
 */
async function canSelfEnroll(
  principal: SessionPrincipal,
  organizationId: string,
  credentialGroupId: string,
  tx?: DbTransaction
): Promise<boolean> {
  try {
    await authorizeOrganizationOperation(
      principal,
      organizationAccountOperations.connect,
      { organizationId },
      tx ? { executor: tx, forShare: true } : {}
    )
  } catch (error) {
    if (
      error instanceof ForbiddenOperationError ||
      error instanceof OrganizationMembershipNotFoundError
    )
      return false
    throw error
  }
  return hasOrganizationSetup(organizationId, credentialGroupId, tx)
}

/** Whether the organization's Connected accounts setup is complete, read through `tx` when given. */
async function hasOrganizationSetup(
  organizationId: string,
  credentialGroupId: string,
  tx?: DbTransaction
): Promise<boolean> {
  try {
    await requireOrganizationAccountsSetup(organizationId, credentialGroupId, tx)
    return true
  } catch (error) {
    if (error instanceof OrganizationAccountsSetupRequiredError) return false
    throw error
  }
}

/**
 * Decides what the signed-in person may do with a connect URL. Reads only. The person must
 * already hold an enrollment, bound to them or requested at their verified email and not yet
 * expired, or be an organization member who passes the member self-enroll checks; such a member's
 * expired request is offered as self-enrollment and renewed, while anyone else sees `expired`. A link made for
 * another address (its `for` handle does not match the viewer) is refused before anything about
 * the viewer's own enrollment is said, and never offers self-enrollment.
 */
async function decideConnectTarget(
  principal: SessionPrincipal,
  input: CredentialGroupConnectInput
): Promise<ConnectDecision> {
  const subject = await loadCredentialGroupConnectSubject({
    publicId: input.publicId,
    userId: principal.userId,
  })
  if (!subject || subject.group.status !== 'active') return UNAVAILABLE
  const { group, enrollment, viewer } = subject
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
  if (!viewer.emailVerified) return { kind: 'verify_email' }
  const { organizationName } = group

  if (
    input.requestHandle !== undefined &&
    !connectRequestHandleMatches(input.requestHandle, group.id, viewer.email)
  )
    return { kind: 'different_email' }
  if (enrollment?.userId && enrollment.userId !== principal.userId)
    return {
      kind: 'wrong_account',
      organizationName,
      maskedEmail: maskEnrollmentEmail(enrollment.email),
    }
  if (enrollment && isEnrollmentRevoked(enrollment))
    return { kind: 'revoked', organizationName, provider }
  const expired = enrollment !== null && isEnrollmentRequestExpired(enrollment)
  if (expired || !enrollment) {
    if (!group.organizationId || !(await canSelfEnroll(principal, group.organizationId, group.id)))
      return expired
        ? { kind: 'expired', organizationName, provider }
        : { kind: 'not_invited', organizationName, provider }
  } else if (
    !enrollment.userId &&
    group.organizationId &&
    !(await hasOrganizationSetup(group.organizationId, group.id))
  ) {
    return UNAVAILABLE
  }
  const { organizationId } = group
  const mayEnroll = (tx: DbTransaction) =>
    organizationId ? canSelfEnroll(principal, organizationId, group.id, tx) : Promise.resolve(false)
  if (options.length > 1)
    return {
      kind: 'choose_option',
      organizationName,
      provider,
      options: options.map(({ id, label }) => ({ id, label })),
    }
  return {
    kind: enrollment && !expired ? 'ready_to_connect' : 'confirm_self_enrollment',
    organizationName,
    provider,
    optionId: option.id,
    credentialGroupId: group.id,
    target: !enrollment
      ? { kind: 'self_enrollment', mayEnroll }
      : expired
        ? { kind: 'renew_expired_enrollment', enrollmentId: enrollment.id, mayEnroll }
        : { kind: 'enrollment', enrollmentId: enrollment.id },
  }
}

function isOffer(decision: ConnectDecision): decision is Extract<ConnectDecision, ConnectOffer> {
  return decision.kind === 'ready_to_connect' || decision.kind === 'confirm_self_enrollment'
}

/**
 * Shows the person what the connect URL will do for them, or that their account is already
 * connected, so a link opened again does not run the provider's consent again. Reads only: no
 * enrollment, link, or audit.
 */
export const openCredentialGroupConnect = defineAuthorizedCredentialUserUseCase({
  operation: credentialGroupConnectOperations.open,
  async execute({
    principal,
    input,
  }: {
    principal: SessionPrincipal
    input: CredentialGroupConnectInput
  }): Promise<CredentialGroupConnectOutcome> {
    const decision = await decideConnectTarget(principal, input)
    if (!isOffer(decision)) return decision
    const { kind, organizationName, provider, optionId, target } = decision
    const connection =
      target.kind === 'enrollment'
        ? await findConnectConnectionStatus({
            enrollmentId: target.enrollmentId,
            optionId,
            userId: principal.userId,
          })
        : null
    if (connection === 'active') return { kind: 'already_connected', organizationName, provider }
    return { kind, organizationName, provider, optionId, reconnect: connection === 'needs_reauth' }
  },
})

/** What starting a connection did: minted the person's focused link, or why it did not. */
type CredentialGroupConnectStart =
  | CredentialGroupConnectRefusal
  | { kind: 'started'; invitationToken: string; optionId: string }

interface StartedConnect {
  kind: 'started'
  invitationToken: string
  optionId: string
  credentialGroupId: string
  enrollmentId: string
  created: boolean
  bound: boolean
  renewed: boolean
}

const recordCredentialGroupConnectStart = defineAuthorizedCredentialUserUseCase({
  operation: credentialGroupConnectOperations.start,
  async execute({
    principal,
    input,
  }: {
    principal: SessionPrincipal
    input: CredentialGroupConnectInput
  }): Promise<CredentialGroupConnectRefusal | StartedConnect> {
    const decision = await decideConnectTarget(principal, input)
    if (!isOffer(decision)) return decision
    const issued = await issueCredentialGroupConnectLink({
      credentialGroupId: decision.credentialGroupId,
      userId: principal.userId,
      optionId: decision.optionId,
      target: decision.target,
    })
    if (!issued.issued)
      return issued.reason === 'unavailable'
        ? UNAVAILABLE
        : {
            kind: issued.reason,
            organizationName: decision.organizationName,
            provider: decision.provider,
          }
    return {
      kind: 'started',
      invitationToken: issued.token,
      optionId: decision.optionId,
      credentialGroupId: decision.credentialGroupId,
      enrollmentId: issued.enrollmentId,
      created: issued.created,
      bound: issued.bound,
      renewed: issued.renewed,
    }
  },
  projectAudit: ({ result }) =>
    result.kind === 'started' && (result.created || result.bound)
      ? {
          workspaceId: null,
          action: AuditAction.CREDENTIAL_GROUP_UPDATED,
          resourceType: AuditResourceType.CREDENTIAL_GROUP,
          resourceId: result.credentialGroupId,
          description: result.created
            ? 'Enrolled themselves to connect an account'
            : result.renewed
              ? 'Renewed an expired request to connect an account'
              : 'Accepted a request to connect an account',
          metadata: {
            enrollmentId: result.enrollmentId,
            optionId: result.optionId,
            created: result.created,
            bound: result.bound,
            renewed: result.renewed,
          },
        }
      : [],
})

/**
 * Starts the connection the connect page offered, from its same-origin POST. In one transaction
 * it enrolls a member enrolling themselves, binds the person to an enrollment requested at their
 * email, and mints a one-hour link focused on the one option, so a revocation either lands first
 * (and the person is told) or kills the new link. Creating or binding an enrollment is audited;
 * minting a link for one already bound is not, since the person can repeat it freely. The result
 * carries only what the caller needs to continue.
 */
export const startCredentialGroupConnect: OperationUseCase<
  typeof credentialGroupConnectOperations.start,
  CredentialGroupConnectInput,
  CredentialGroupConnectStart
> = {
  ...recordCredentialGroupConnectStart,
  async execute(args) {
    const result = await recordCredentialGroupConnectStart.execute(args)
    if (result.kind !== 'started') return result
    return { kind: 'started', invitationToken: result.invitationToken, optionId: result.optionId }
  },
}
