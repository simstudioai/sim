import { AuditAction, AuditResourceType } from '@sim/audit'
import { isValidEmailSyntax, normalizeEmail } from '@sim/utils/string'
import { type AuthorizingUseCase, defineAuthorizedWorkspaceUseCase } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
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
  organizationAccountPolicyAllowsWorkspace,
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
  findCredentialGroupProviderFromProviderId,
  getCredentialGroupProviderId,
  getCredentialGroupProviderService,
  isCredentialGroupProvider,
} from '@/lib/credential-groups/providers'

export interface OrganizationAccountConnectionInput {
  workspaceId: string
  email: string
  /** Credential provider ID, as Find Organization Account takes it. */
  providerId: string
  /** Where the connect page offers to send the person once connected; never a URL. */
  returnTo?: ConnectReturnDestination
}

export interface OrganizationAccountConnectionStatusResult {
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
  const options = context.options.flatMap((option) =>
    option.status === 'active' &&
    isCredentialGroupProvider(option.provider) &&
    getCredentialGroupProviderId(option.provider) === providerId
      ? [{ ...option, provider: option.provider }]
      : []
  )
  const [first] = options
  if (!first)
    throw new OrchestrationError(
      'validation',
      `The ${integrationLabel(providerId)} integration is not active in this credential group`
    )
  const allowed = options.filter((option) =>
    organizationAccountPolicyAllowsWorkspace(
      policy,
      context.workspaceId,
      `oauth:${option.provider}`
    )
  )
  if (!allowed.length)
    throw new OrchestrationError(
      'forbidden',
      `This workspace is not allowed to use the ${integrationLabel(providerId)} integration`
    )
  return { options: allowed, label: first.label }
}

/** The connect URL for one person: its `for` handle tells the page whom it was made for. */
function personConnectUrl(
  context: OrganizationAccountsWorkspaceContext,
  email: string,
  input: OrganizationAccountConnectionInput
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
  execute: async ({ input, context }): Promise<OrganizationAccountConnectionStatusResult> => {
    const email = requireEmail(input.email)
    const { options } = requireAllowedProviderOptions(
      context,
      requireWorkspacePolicy(context),
      input.providerId
    )
    const { status, credentialId } = await loadOrganizationAccountConnectionStatus({
      organizationId: context.organizationId,
      credentialGroupId: context.credentialGroupId,
      credentialGroupOptionIds: options.map((option) => option.id),
      email,
      providerId: input.providerId,
    })
    return {
      status,
      connected: status === 'connected',
      credentialId,
      connectUrl: personConnectUrl(context, email, input),
    }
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
