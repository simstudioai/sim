import { AuditAction, AuditResourceType } from '@sim/audit'
import type { ExecutorOrganizationDelegatedPrincipal, Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { isValidEmailSyntax, normalizeEmail } from '@sim/utils/string'
import { and, eq } from 'drizzle-orm'
import { type AuthorizingUseCase, defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  CREDENTIAL_GROUP_DELEGATION_AUDIENCE,
  credentialGroupDelegationPolicy,
  requireCredentialGroupWorkflowActor,
  requireCurrentWorkflow,
} from '@/lib/credential-groups/application/authorization'
import { credentialGroupOperations } from '@/lib/credential-groups/application/operations'
import {
  type OrganizationAccountsWorkspaceContext,
  requireOrganizationAccountsWorkspaceAccess,
  resolveOrganizationAccountsWorkspaceContext,
} from '@/lib/credential-groups/application/organization-workspace-access'
import {
  type OrganizationAccountAccessPolicy,
  organizationAccountPolicyAllowsProvider,
} from '@/lib/credential-groups/application/workspace-access-policy'
import { connectRequestHandle } from '@/lib/credential-groups/connect-request-handle'
import type { ConnectReturnDestination } from '@/lib/credential-groups/connect-return'
import { buildCredentialGroupConnectUrl } from '@/lib/credential-groups/connect-url'
import {
  CONNECTION_REQUESTS_OFF,
  connectionRequestRefusal,
} from '@/lib/credential-groups/connection-request-policy'
import {
  deliverConnectionRequestEmailSoon,
  loadConnectionRequestPolicy,
  loadOrganizationAccountConnectionStatus,
  type OrganizationAccountConnectionStatus,
  recordCredentialGroupConnectionRequest,
} from '@/lib/credential-groups/connection-requests'
import {
  type CredentialGroupEnrollmentAccess,
  loadCredentialGroupEnrollmentAccessForSubject,
} from '@/lib/credential-groups/credentials'
import {
  activeOptionsForProviderId,
  findCredentialGroupProviderFromProviderId,
  getCredentialGroupProviderService,
} from '@/lib/credential-groups/providers'

interface OrganizationAccountConnectionInput {
  workspaceId: string
  email: string
  /** Credential provider ID, as Find Organization Account takes it. */
  providerId: string
  /** Where the connect page offers to send the person once connected; never a URL. */
  returnTo?: ConnectReturnDestination
}

type AskerAccountInput = Omit<OrganizationAccountConnectionInput, 'email'> & {
  /**
   * The run's person, as a second principal beside the run's workspace authority, never as an ID:
   * the organization delegation `createExecutorOrganizationPrincipal` minted from `principal`.
   */
  asker: ExecutorOrganizationDelegatedPrincipal
}

interface OrganizationAccountConnectionStatusResult {
  status: OrganizationAccountConnectionStatus
  connected: boolean
  credentialId: string | null
  connectUrl: string
}

/** Identical for every person, so a workflow cannot tell invited, revoked, or connected apart. */
interface OrganizationAccountConnectionRequestResult {
  requested: true
  connectUrl: string
}

function requireEmail(value: string): string {
  const email = normalizeEmail(value)
  if (!isValidEmailSyntax(email))
    throw new OrchestrationError('validation', 'Email must be a valid address')
  return email
}

/**
 * A request is bound to the address an enrollment would be. A `+` alias would let one mailbox
 * collect several enrollments and daily-limit slots, so it is refused before anything is read.
 */
function requireRequestableEmail(value: string): string {
  const email = requireEmail(value)
  if (email.slice(0, email.lastIndexOf('@')).includes('+'))
    throw new OrchestrationError(
      'validation',
      "Use the person's primary email address, without a + alias"
    )
  return email
}

/** The integration's name for an error message; the raw ID when no integration has it. */
function integrationLabel(providerId: string): string {
  const provider = findCredentialGroupProviderFromProviderId(providerId)
  return provider ? getCredentialGroupProviderService(provider).name : providerId
}

/**
 * Resolves the group options collecting this provider that the executing workspace may use,
 * refusing an inactive or disallowed integration by name.
 */
function requireAllowedProviderOptions(
  context: OrganizationAccountsWorkspaceContext,
  policy: OrganizationAccountAccessPolicy,
  providerId: string
) {
  if (context.status !== 'active')
    throw new OrchestrationError('conflict', 'Credential group is disabled')
  const options = activeOptionsForProviderId(context.options, providerId)
  const [first] = options
  if (!first)
    throw new OrchestrationError(
      'validation',
      `The ${integrationLabel(providerId)} integration is not active in this credential group`
    )
  if (!organizationAccountPolicyAllowsProvider(policy, context.workspaceId, first.provider))
    throw new OrchestrationError(
      'forbidden',
      `The Access tab doesn’t give this workspace the ${integrationLabel(providerId)} integration`
    )
  return { options, label: first.label }
}

/** The connect URL for one person: its `for` handle tells the page whom it was made for. */
function personConnectUrl(
  context: OrganizationAccountsWorkspaceContext,
  email: string,
  input: Pick<OrganizationAccountConnectionInput, 'providerId' | 'returnTo'>
): string {
  return buildCredentialGroupConnectUrl({
    publicId: context.publicId,
    provider: input.providerId,
    returnTo: input.returnTo,
    requestHandle: connectRequestHandle(context.credentialGroupId, email),
  })
}

function requireWorkspacePolicy(context: OrganizationAccountsWorkspaceContext) {
  const policy = context.workspaceAccessPolicy
  if (!policy) throw new Error('Connection lookups require workspace policy authorization')
  return policy
}

export const getOrganizationAccountConnectionStatus = defineAuthorizedWorkspaceUseCase({
  operation: credentialGroupOperations.getConnectionStatus,
  resolveContext: ({ input }: { input: OrganizationAccountConnectionInput }) =>
    resolveOrganizationAccountsWorkspaceContext(input.workspaceId),
  authorizationOptions: { delegation: credentialGroupDelegationPolicy },
  async authorizeResource({ principal, context }) {
    requireCredentialGroupWorkflowActor(principal)
    context.workspaceAccessPolicy = await requireOrganizationAccountsWorkspaceAccess(context)
  },
  execute: async ({ input, context }) => {
    const email = requireEmail(input.email)
    const { options } = requireAllowedProviderOptions(
      context,
      requireWorkspacePolicy(context),
      input.providerId
    )
    return connectionStatusFor(context, options, { ...input, email }, email)
  },
})

/**
 * The person's status, read from the enrollment at `enrolledEmail` (none: not connected), with a
 * connect link for `input.email`, the address the connect page checks the viewer against.
 */
async function connectionStatusFor(
  context: OrganizationAccountsWorkspaceContext,
  options: { id: string }[],
  input: OrganizationAccountConnectionInput,
  enrolledEmail: string | null
): Promise<OrganizationAccountConnectionStatusResult> {
  const { status, credentialId } = enrolledEmail
    ? await loadOrganizationAccountConnectionStatus({
        organizationId: context.organizationId,
        credentialGroupId: context.credentialGroupId,
        credentialGroupOptionIds: options.map((option) => option.id),
        email: enrolledEmail,
        providerId: input.providerId,
      })
    : { status: 'not_connected' as const, credentialId: null }
  return {
    status,
    connected: status === 'connected',
    credentialId,
    connectUrl: personConnectUrl(context, input.email, input),
  }
}

/** Shown for a run with no person: a schedule, workspace API key, chat, or other webhook. */
export const NO_ASKER_MESSAGE =
  'This uses the account of the person who started the run, and this run has no person: start it in Sim, or from a message to your own Slack bot.'

const ASKER_MISMATCH =
  'Sim could not match the person asking to their own organization accounts, so it used none.'

/**
 * The asker's user ID, from the organization delegation the executor minted out of the same
 * binding as `principal`: one `delegationId`, audience and organization.
 */
function requireRunAsker(
  principal: Principal,
  asker: ExecutorOrganizationDelegatedPrincipal,
  context: OrganizationAccountsWorkspaceContext
): string {
  if (
    principal.kind !== 'delegated' ||
    asker.kind !== 'organization_delegated' ||
    asker.delegationId !== principal.delegationId ||
    asker.audience !== CREDENTIAL_GROUP_DELEGATION_AUDIENCE ||
    asker.organizationId !== context.organizationId ||
    asker.resourceScope.workspaceId !== context.workspaceId
  )
    throw new OrchestrationError('forbidden', ASKER_MISMATCH)
  return asker.subjectUserId
}

/**
 * The asker's own enrollment, after checking that the asker is this run's subject: the Sim user
 * who started it, or the member whose connected Slack account sent the message.
 */
async function requireAskerEnrollment(
  principal: Principal,
  credentialGroupId: string,
  askerUserId: string
): Promise<CredentialGroupEnrollmentAccess | null> {
  const subject = requireCredentialGroupWorkflowActor(principal)
  if (!subject) throw new OrchestrationError('forbidden', NO_ASKER_MESSAGE)
  if (subject.kind === 'sim_user' && subject.userId !== askerUserId)
    throw new OrchestrationError('forbidden', ASKER_MISMATCH)
  const own = await loadCredentialGroupEnrollmentAccessForSubject(credentialGroupId, {
    kind: 'sim_user',
    userId: askerUserId,
  })
  if (subject.kind === 'sim_user') return own
  const bySender = await loadCredentialGroupEnrollmentAccessForSubject(credentialGroupId, subject)
  if (!own || bySender?.enrollmentId !== own.enrollmentId)
    throw new OrchestrationError('forbidden', ASKER_MISMATCH)
  return own
}

/** The address the connect page checks a link against: the person's current verified email. */
async function requireVerifiedEmail(userId: string): Promise<string> {
  const [row] = await db
    .select({ email: user.email })
    .from(user)
    .where(and(eq(user.id, userId), eq(user.emailVerified, true)))
    .limit(1)
  if (!row)
    throw new OrchestrationError(
      'forbidden',
      'Verify your email address in Sim before a workflow can use your organization accounts.'
    )
  return normalizeEmail(row.email)
}

/**
 * Get Connection Status for the person who started the run instead of an email the workflow
 * supplies. Someone with no enrollment is never looked up by email, which could land on an
 * enrollment another person still holds.
 *
 * Two identities, each doing one job: `principal` is the run's executor delegation and authorizes
 * the workspace as every Credential block operation does, and `input.asker` names the person,
 * accepted only as a delegation minted from that same binding. No input can name anyone else.
 */
export const getAskerAccountConnectionStatus = defineAuthorizedWorkspaceUseCase({
  operation: credentialGroupOperations.getConnectionStatus,
  resolveContext: ({ input }: { input: AskerAccountInput }) =>
    resolveOrganizationAccountsWorkspaceContext(input.workspaceId),
  authorizationOptions: { delegation: credentialGroupDelegationPolicy },
  async authorizeResource({ principal, context }) {
    requireCredentialGroupWorkflowActor(principal)
    context.workspaceAccessPolicy = await requireOrganizationAccountsWorkspaceAccess(context)
  },
  execute: async ({ principal, input: { asker, ...request }, context }) => {
    const { options } = requireAllowedProviderOptions(
      context,
      requireWorkspacePolicy(context),
      request.providerId
    )
    const askerUserId = requireRunAsker(principal, asker, context)
    const enrollment = await requireAskerEnrollment(
      principal,
      context.credentialGroupId,
      askerUserId
    )
    const email = await requireVerifiedEmail(askerUserId)
    return connectionStatusFor(context, options, { ...request, email }, enrollment?.email ?? null)
  },
})

interface RecordedRequest extends OrganizationAccountConnectionRequestResult {
  enrollmentId: string
  created: boolean
  workflowId: string
  providerId: string
}

/** Records the request; its result carries the enrollment only for the audit row. */
const recordOrganizationAccountConnectionRequest = defineAuthorizedWorkspaceUseCase({
  operation: credentialGroupOperations.requestConnection,
  resolveContext: async ({ input }: { input: OrganizationAccountConnectionInput }) => {
    const context = await resolveOrganizationAccountsWorkspaceContext(input.workspaceId)
    const { policy } = await loadConnectionRequestPolicy(context.credentialGroupId)
    return { ...context, connectionRequestPolicy: policy ?? CONNECTION_REQUESTS_OFF }
  },
  authorizationOptions: { delegation: credentialGroupDelegationPolicy },
  async authorizeResource({ principal, context }) {
    requireCredentialGroupWorkflowActor(principal)
    context.workspaceAccessPolicy = await requireOrganizationAccountsWorkspaceAccess(context)
  },
  execute: async ({ principal, input, context }): Promise<RecordedRequest> => {
    const { workflowId } = requireCurrentWorkflow(principal)
    const email = requireRequestableEmail(input.email)
    const accessPolicy = requireWorkspacePolicy(context)
    const policy = context.connectionRequestPolicy
    const refusal = connectionRequestRefusal(policy, {
      workspaceId: context.workspaceId,
      email,
      providerId: input.providerId,
      integration: integrationLabel(input.providerId),
    })
    if (refusal) throw new OrchestrationError('forbidden', refusal)
    const { label } = requireAllowedProviderOptions(context, accessPolicy, input.providerId)

    const connectUrl = personConnectUrl(context, email, input)
    const recorded = await recordCredentialGroupConnectionRequest({
      credentialGroupId: context.credentialGroupId,
      email,
      workspaceId: context.workspaceId,
      workflowId,
      providerId: input.providerId,
      providerName: label,
      connectUrl,
      dailyLimit: policy.dailyLimit,
      sendEmail: policy.sendEmail,
    })
    if (recorded.emailEventId) deliverConnectionRequestEmailSoon(recorded.emailEventId)
    return {
      requested: true,
      connectUrl,
      enrollmentId: recorded.enrollmentId,
      created: recorded.created,
      workflowId,
      providerId: input.providerId,
    }
  },
  projectAudit: ({ context, result }) => ({
    action: AuditAction.CREDENTIAL_GROUP_UPDATED,
    resourceType: AuditResourceType.CREDENTIAL_GROUP,
    resourceId: context.credentialGroupId,
    resourceName: context.name,
    description: 'A workflow requested an account connection',
    metadata: {
      workflowId: result.workflowId,
      providerId: result.providerId,
      enrollmentId: result.enrollmentId,
      created: result.created,
    },
  }),
})

/**
 * Asks a person to connect one integration on a workflow's behalf. Authority is the
 * organization admin's connection request policy, checked here rather than through the
 * operation's role: an actorless deployed run has no role to check. Policy refusals are the
 * workflow author's configuration problem and say so; per-person outcomes all look the same,
 * so the result is only the public shape: which enrollment was used, or whether one was
 * created, never leaves this module.
 */
export const requestOrganizationAccountConnection: AuthorizingUseCase<
  typeof credentialGroupOperations.requestConnection,
  OrganizationAccountConnectionInput,
  OrganizationAccountConnectionRequestResult
> = {
  ...recordOrganizationAccountConnectionRequest,
  async execute(args) {
    const { requested, connectUrl } = await recordOrganizationAccountConnectionRequest.execute(args)
    return { requested, connectUrl }
  },
}
