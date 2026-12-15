import {
  isUserCredentialPrincipal,
  type Principal,
  requirePrincipalSubjectUserId,
  toPrincipalActor,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import { user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isOrgAdminRole } from '@sim/platform-authz/predicates'
import { normalizeEmail } from '@sim/utils/string'
import { eq } from 'drizzle-orm'
import { getUserOrganization } from '@/lib/billing/organizations/membership'
import {
  type ApplicationOperation,
  assertOperationPrincipal,
  defineAuthorizedWorkspaceUseCase,
  ForbiddenOperationError,
  type OperationUseCase,
} from '@/lib/core/application'
import { authorizeOrganizationOperation } from '@/lib/core/application/organization-authorization'
import { defineOrganizationOperation } from '@/lib/core/application/organization-operation'
import {
  authorizeWorkspaceOperation,
  requireAllowedWorkspacePrincipal,
} from '@/lib/core/application/workspace-authorization'
import { isInvitationsDisabled } from '@/lib/core/config/env-flags'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import {
  invitationAuthorityOperations,
  invitationOperations,
  workspaceInvitationOperations,
} from '@/lib/invitations/application/operations'
import {
  DirectGrantContextChangedError,
  type GrantWorkspaceAccessDirectlyInput,
  grantWorkspaceAccessDirectly,
} from '@/lib/invitations/direct-grant'
import { MAX_INVITE_EMAILS, MAX_INVITE_WORKSPACES } from '@/lib/invitations/limits'
import { prepareOrganizationInvitationContext } from '@/lib/invitations/organization-invitations'
import {
  createWorkspaceInvitation,
  type InvitationMembership,
  prepareWorkspaceInvitationContext,
  WorkspaceInvitationError,
  type WorkspaceInvitationResult,
} from '@/lib/invitations/workspace-invitations'
import { createOrganizationInvitation } from '@/lib/organizations/application/invitations'
import { assertWorkspaceCapability } from '@/lib/permission-groups/capability-assertions'
import {
  type ActiveWorkspaceApplicationContext,
  loadWorkspaceApplicationContext,
  resolveActiveWorkspaceApplicationContext,
} from '@/lib/workspaces/application/context'
import {
  getWorkspaceWithOwner,
  hasWorkspaceAdminAccess,
  type WorkspaceWithOwner,
} from '@/lib/workspaces/permissions/utils'
import { getWorkspaceInvitePolicy } from '@/lib/workspaces/policy'
import { InvitationsNotAllowedError } from '@/ee/access-control/utils/permission-check'
import {
  fileWorkspaceMembershipRequest,
  findInvitee,
  groupRequiresInvitationApproval,
  notInOrganizationRefusal,
  requiresInvitationApproval,
} from '@/ee/access-requests/lib/application/membership-requests'

const logger = createLogger('InvitationBatch')

export interface SendInvitationBatchInput {
  workspaceIds: string[]
  organizationId?: string
  emails: string[]
  permission?: 'admin' | 'write' | 'read'
  membership?: InvitationMembership
}

interface SendInvitationBatchResult {
  success: boolean
  successful: string[]
  added: string[]
  failed: { email: string; error: string }[]
  invitations: WorkspaceInvitationResult[]
  /** Invitations that became requests for an organization admin to approve, one per workspace. */
  requested: { email: string; workspaceId: string; requestId: string; alreadyPending: boolean }[]
}

/**
 * A workspace where the inviter's group requires invitation approval. An inviter who is not an
 * organization owner or admin turns each invitation of a member into a request; one who is, the
 * approver, adds members directly and invites anyone else under `invitations.send`.
 */
interface ApprovalWorkspace {
  workspaceId: string
  organizationId: string
  workspaceName: string
}

/**
 * Splits off the workspaces where the inviter's group requires invitation approval. Checks the
 * inviter is an admin of each one before saying anything about it, as sending an invitation does.
 */
async function selectApprovalWorkspaces(
  inviterId: string,
  workspaceIds: readonly string[]
): Promise<{ workspaces: ApprovalWorkspace[]; inviterIsApprover: boolean }> {
  const approval: ApprovalWorkspace[] = []
  for (const workspaceId of workspaceIds) {
    /** A missing workspace is left to the invitation path, which reports it as before. */
    const organizationId = (await loadWorkspaceApplicationContext(workspaceId))
      ?.workspaceOrganizationId
    if (
      !organizationId ||
      !(await groupRequiresInvitationApproval(inviterId, workspaceId, organizationId))
    )
      continue
    const workspaceDetails = await getWorkspaceWithOwner(workspaceId)
    if (!workspaceDetails || !(await hasWorkspaceAdminAccess(inviterId, workspaceId)))
      throw new WorkspaceInvitationError({
        message: 'You need admin permissions to invite users',
        status: 403,
      })
    approval.push({ workspaceId, organizationId, workspaceName: workspaceDetails.name })
  }
  const organizationId = approval[0]?.organizationId
  const inviterMembership = organizationId ? await getUserOrganization(inviterId) : null
  return {
    workspaces: approval,
    inviterIsApprover:
      inviterMembership !== null &&
      inviterMembership.organizationId === organizationId &&
      isOrgAdminRole(inviterMembership.role),
  }
}

/**
 * What one invitation does in the batch: an ordinary invitation over some workspaces (none for an
 * organization invitation), an approver's direct add to an approval workspace, a membership
 * request there, or a refusal.
 */
type InvitationRoute =
  | { kind: 'invite'; workspaceIds: readonly string[] }
  | { kind: 'grant'; workspace: ApprovalWorkspace; inviteeId: string }
  | { kind: 'request'; workspace: ApprovalWorkspace; inviteeId: string }
  | { kind: 'refuse'; error: string }

/**
 * A bounded sequential batch with per-email outcomes. Each item owns its
 * transaction, delivery compensation and audit, so later failures preserve
 * invitations already delivered. Organization-only sends require org admin;
 * workspace sends retain authorization on every canonical target workspace.
 */
export const sendInvitationBatch: OperationUseCase<
  typeof invitationOperations.sendBatch,
  SendInvitationBatchInput,
  SendInvitationBatchResult
> = {
  operation: invitationOperations.sendBatch,
  async execute({ principal, input, request }) {
    requireAllowedWorkspacePrincipal(principal, invitationAuthorityOperations.workspace)
    assertOperationPrincipal(principal, invitationOperations.sendBatch)
    return executeInvitationBatch(principal, input, invitationOperations.sendBatch, request)
  },
}

async function executeInvitationBatch(
  principal: Principal,
  input: SendInvitationBatchInput,
  operation: ApplicationOperation,
  request?: OrchestrationRequestContext
): Promise<SendInvitationBatchResult> {
  const actorId = requirePrincipalSubjectUserId(principal)
  if (
    input.emails.length === 0 ||
    input.emails.length > MAX_INVITE_EMAILS ||
    input.workspaceIds.length > MAX_INVITE_WORKSPACES
  ) {
    throw new WorkspaceInvitationError({ message: 'Invalid invitation batch size.', status: 400 })
  }
  const organizationOnly = input.workspaceIds.length === 0
  if (organizationOnly && (!input.organizationId || input.membership === 'external')) {
    throw new WorkspaceInvitationError({
      message: 'An organization member invitation requires an organization.',
      status: 400,
    })
  }
  const workspaceIds = [...new Set(input.workspaceIds)]
  /** A credential caller is authorized against each workspace's canonical context, read once. */
  let credentialContexts: Map<string, ActiveWorkspaceApplicationContext> | undefined
  const authorizeCredential = async () => {
    if (!isUserCredentialPrincipal(principal)) return
    if (!credentialContexts) {
      credentialContexts = new Map()
      for (const workspaceId of workspaceIds)
        credentialContexts.set(
          workspaceId,
          await resolveActiveWorkspaceApplicationContext(workspaceId)
        )
    }
    if (organizationOnly && input.organizationId) {
      await authorizeOrganizationOperation(
        principal,
        invitationAuthorityOperations.organization,
        {
          organizationId: input.organizationId,
        },
        { executor: db }
      )
    }
    for (const [workspaceId, context] of credentialContexts) {
      await authorizeWorkspaceOperation(
        principal,
        invitationAuthorityOperations.workspace,
        context,
        { executor: db }
      )
      await assertWorkspaceCapability(
        actorId,
        workspaceId,
        'invitations.workspace',
        context.workspaceOrganizationId,
        db
      )
    }
  }
  await authorizeCredential()
  const { workspaces: approvalWorkspaces, inviterIsApprover } = await selectApprovalWorkspaces(
    actorId,
    workspaceIds
  )
  if (approvalWorkspaces.length > 0 && isInvitationsDisabled) throw new InvitationsNotAllowedError()
  const approvalWorkspaceIds = new Set(approvalWorkspaces.map((target) => target.workspaceId))
  const directWorkspaceIds = workspaceIds.filter(
    (workspaceId) => !approvalWorkspaceIds.has(workspaceId)
  )
  const approvalOrganizationId = approvalWorkspaces[0]?.organizationId ?? null
  const [inviter] = await db
    .select({ name: user.name, email: user.email })
    .from(user)
    .where(eq(user.id, actorId))
    .limit(1)
  if (!inviter)
    throw new WorkspaceInvitationError({ message: 'Authenticated user not found.', status: 401 })
  const identity = {
    inviterId: actorId,
    inviterName: inviter.name || inviter.email || 'A user',
    inviterEmail: inviter.email,
    ...(principal.kind !== 'session'
      ? {
          auditActor: {
            id: actorId,
            name: inviter.name || inviter.email || 'A user',
            email: inviter.email,
            metadata: {
              actor: toPrincipalActor(principal),
              operation: operation.id,
            },
          },
        }
      : {}),
  }
  const prepareDirectContext = (workspaceIds: string[]) =>
    prepareWorkspaceInvitationContext({ ...identity, workspaceIds }).catch((error: unknown) => {
      if (isUserCredentialPrincipal(principal) && error instanceof WorkspaceInvitationError) {
        if (error.status === 403) {
          throw new ForbiddenOperationError(
            error.upgradeRequired ? 'ORGANIZATION_PLAN_REQUIRED' : 'INSUFFICIENT_WORKSPACE_ROLE',
            error.message
          )
        }
        if (error.status === 404) throw new OrchestrationError('not_found', 'Workspace not found')
      }
      throw error
    })
  const organizationContext =
    organizationOnly && input.organizationId
      ? await prepareOrganizationInvitationContext({
          ...identity,
          organizationId: input.organizationId,
        })
      : null
  const workspaceContext =
    directWorkspaceIds.length === 0 ? null : await prepareDirectContext(directWorkspaceIds)
  /**
   * The prepared context for each set of workspaces an invitation covers. The direct workspaces'
   * is prepared up front, so a refusal there refuses the batch as before; an approver's invitation
   * of an outsider over every selected workspace is prepared on first need, refusal included.
   */
  const invitationContexts = new Map<string, ReturnType<typeof prepareDirectContext>>()
  if (workspaceContext)
    invitationContexts.set(directWorkspaceIds.join(','), Promise.resolve(workspaceContext))
  const invitationContextFor = (workspaceIds: readonly string[]) => {
    const key = workspaceIds.join(',')
    let context = invitationContexts.get(key)
    if (!context) {
      context = prepareDirectContext([...workspaceIds])
      invitationContexts.set(key, context)
    }
    return context
  }
  const organizationIds = new Set([
    ...(workspaceContext ? [workspaceContext.organizationId] : []),
    ...approvalWorkspaces.map((target) => target.organizationId),
  ])
  if (
    organizationIds.size > 1 ||
    (input.organizationId &&
      [...organizationIds].some((organizationId) => organizationId !== input.organizationId))
  ) {
    throw new WorkspaceInvitationError({
      message: 'Selected workspaces do not belong to this organization.',
      status: 400,
    })
  }
  /** A credential caller's authority over the workspace, read again in the write transaction. */
  const authorizeLockedCredential = async (
    tx: DbOrTx,
    workspace: Pick<WorkspaceWithOwner, 'id' | 'organizationId' | 'allowPersonalApiKeys'>
  ) => {
    if (!isUserCredentialPrincipal(principal)) return
    await authorizeWorkspaceOperation(
      principal,
      invitationAuthorityOperations.workspace,
      {
        workspaceId: workspace.id,
        workspaceOrganizationId: workspace.organizationId,
        allowPersonalApiKeys: workspace.allowPersonalApiKeys,
      },
      { executor: tx, forUpdate: true }
    )
  }
  /**
   * Rechecks admission in each write transaction: the inviter's authority for a credential
   * caller, the send capability on the invitation path, an approver's organization role on
   * theirs, and the workspace's invite policy.
   */
  const lockedWorkspaceCheck =
    (
      organizationId: string | null,
      admission: 'send' | 'approver'
    ): GrantWorkspaceAccessDirectlyInput['validateLockedWorkspace'] =>
    async (tx, workspace) => {
      if (workspace.organizationId !== organizationId) {
        throw new WorkspaceInvitationError({
          message:
            'A selected workspace changed organizations. Review the selection and try again.',
          status: 409,
        })
      }
      await authorizeLockedCredential(tx, workspace)
      if (admission === 'send') {
        await assertWorkspaceCapability(
          actorId,
          workspace.id,
          'invitations.send',
          workspace.organizationId,
          tx
        )
        if (await requiresInvitationApproval(actorId, workspace.id, workspace.organizationId, tx))
          throw new WorkspaceInvitationError({
            message:
              'Your organization now requires approval for invitations. Send the invitation again.',
            status: 409,
          })
      } else {
        const membership = await getUserOrganization(actorId, tx)
        if (membership?.organizationId !== organizationId || !isOrgAdminRole(membership.role))
          throw new WorkspaceInvitationError({
            message: 'Your organization role changed. Review the invitation and try again.',
            status: 409,
          })
        /** An approver adds directly only while approval stands in for withheld invitations. */
        if (
          !organizationId ||
          !(await groupRequiresInvitationApproval(actorId, workspace.id, organizationId, tx))
        )
          await assertWorkspaceCapability(
            actorId,
            workspace.id,
            'invitations.send',
            workspace.organizationId,
            tx
          )
      }
      const policy = await getWorkspaceInvitePolicy(workspace, tx)
      if (!policy.allowed) {
        throw new WorkspaceInvitationError({
          message: policy.reason ?? 'Invites are disabled for this workspace.',
          status: 403,
          upgradeRequired: policy.upgradeRequired,
        })
      }
      return policy
    }
  const result: SendInvitationBatchResult = {
    success: true,
    successful: [],
    added: [],
    failed: [],
    invitations: [],
    requested: [],
  }
  const recordFailure = (error: unknown, normalizedEmail: string) => {
    if (
      error instanceof WorkspaceInvitationError ||
      error instanceof InvitationsNotAllowedError ||
      error instanceof ForbiddenOperationError ||
      (error instanceof OrchestrationError && error.code !== 'internal')
    ) {
      result.failed.push({
        email:
          error instanceof WorkspaceInvitationError
            ? (error.email ?? normalizedEmail)
            : normalizedEmail,
        error:
          isUserCredentialPrincipal(principal) &&
          error instanceof WorkspaceInvitationError &&
          error.status >= 500
            ? 'Unable to confirm invitation delivery. Check workspace members and invitations before retrying.'
            : error.message,
      })
      return
    }
    if (error instanceof DirectGrantContextChangedError) {
      result.failed.push({
        email: normalizedEmail,
        error: 'Workspace access or organization membership changed. Refresh and try again.',
      })
      return
    }
    logger.error('Invitation batch item failed', { email: normalizedEmail, error })
    result.failed.push({
      email: normalizedEmail,
      error: isUserCredentialPrincipal(principal)
        ? 'Unable to confirm the invitation outcome. Check workspace members and invitations before retrying.'
        : 'Failed to create invitation. Please try again.',
    })
  }
  const recordInvitation = (invitation: WorkspaceInvitationResult) => {
    if (invitation.instantAdd) {
      if (invitation.outcome === 'added' && !result.added.includes(invitation.email))
        result.added.push(invitation.email)
    } else {
      result.successful.push(invitation.email)
    }
    result.invitations.push(invitation)
  }
  const permission = input.permission ?? 'read'
  /** Where each email goes, decided once from the workspaces and whether they belong. */
  const routeEmail = async (normalizedEmail: string): Promise<InvitationRoute[]> => {
    if (organizationOnly) return [{ kind: 'invite', workspaceIds: [] }]
    const direct: InvitationRoute[] =
      directWorkspaceIds.length > 0 ? [{ kind: 'invite', workspaceIds: directWorkspaceIds }] : []
    if (!approvalOrganizationId) return direct
    const invitee = await findInvitee(normalizedEmail, approvalOrganizationId)
    if (!invitee?.organizationRole) {
      return inviterIsApprover
        ? [{ kind: 'invite', workspaceIds }]
        : [{ kind: 'refuse', error: notInOrganizationRefusal(normalizedEmail) }, ...direct]
    }
    return [
      ...approvalWorkspaces.map(
        (workspace): InvitationRoute => ({
          kind: inviterIsApprover ? 'grant' : 'request',
          workspace,
          inviteeId: invitee.id,
        })
      ),
      ...direct,
    ]
  }
  const sendInvitation = async (email: string, workspaceIds: readonly string[]) => {
    if (workspaceIds.length === 0) {
      if (!organizationContext) throw new Error('Invitation batch has no authorized context')
      return createOrganizationInvitation.execute({
        principal,
        input: {
          organizationId: organizationContext.organizationId,
          email,
          role: input.membership === 'admin' ? 'admin' : 'member',
        },
        request,
      })
    }
    const context = await invitationContextFor(workspaceIds)
    return createWorkspaceInvitation({
      context,
      email,
      permission: input.permission,
      membership: input.membership,
      request,
      validateLockedWorkspace: lockedWorkspaceCheck(context.organizationId, 'send'),
    })
  }
  const runRoute = async (route: InvitationRoute, email: string, normalizedEmail: string) => {
    switch (route.kind) {
      case 'refuse':
        result.failed.push({ email: normalizedEmail, error: route.error })
        return
      case 'invite':
        recordInvitation(await sendInvitation(email, route.workspaceIds))
        return
      case 'grant': {
        const granted = await grantWorkspaceAccessDirectly({
          userId: route.inviteeId,
          email: normalizedEmail,
          workspaceId: route.workspace.workspaceId,
          workspaceName: route.workspace.workspaceName,
          permission,
          organizationId: route.workspace.organizationId,
          actorId,
          actorName: identity.inviterName,
          actorEmail: identity.inviterEmail,
          ...(identity.auditActor ? { auditActor: identity.auditActor } : {}),
          request,
          validateLockedWorkspace: lockedWorkspaceCheck(route.workspace.organizationId, 'approver'),
        })
        recordInvitation({
          id: route.inviteeId,
          email: normalizedEmail,
          workspaceIds: granted.outcome === 'unchanged' ? [] : [route.workspace.workspaceId],
          permission: granted.permission,
          membershipIntent: 'internal',
          instantAdd: true,
          outcome: granted.outcome,
        })
        return
      }
      case 'request': {
        const filed = await fileWorkspaceMembershipRequest({
          inviterId: actorId,
          inviterName: identity.inviterName,
          workspaceId: route.workspace.workspaceId,
          organizationId: route.workspace.organizationId,
          invitee: { id: route.inviteeId, email: normalizedEmail },
          permission,
          audit: { operation, principal, request },
          authorizeLocked: async (tx) => {
            const workspace = await getWorkspaceWithOwner(route.workspace.workspaceId, {
              executor: tx,
            })
            if (!workspace) throw new OrchestrationError('not_found', 'Workspace not found')
            await authorizeLockedCredential(tx, workspace)
          },
        })
        if (filed.outcome === 'refused') {
          result.failed.push({ email: normalizedEmail, error: filed.error })
        } else {
          result.requested.push({
            email: normalizedEmail,
            workspaceId: route.workspace.workspaceId,
            requestId: filed.requestId,
            alreadyPending: filed.alreadyPending,
          })
        }
        return
      }
    }
  }
  const seenEmails = new Set<string>()
  for (const email of input.emails) {
    const normalizedEmail = normalizeEmail(email)
    if (seenEmails.has(normalizedEmail)) {
      result.failed.push({
        email: normalizedEmail,
        error: `${normalizedEmail} appears more than once in this invitation batch`,
      })
      continue
    }
    seenEmails.add(normalizedEmail)
    try {
      await authorizeCredential()
    } catch (error) {
      recordFailure(error, normalizedEmail)
      continue
    }
    let routes: InvitationRoute[]
    try {
      routes = await routeEmail(normalizedEmail)
    } catch (error) {
      recordFailure(error, normalizedEmail)
      continue
    }
    for (const route of routes) {
      try {
        await runRoute(route, email, normalizedEmail)
      } catch (error) {
        recordFailure(error, normalizedEmail)
      }
    }
  }
  result.success = result.failed.length === 0
  return result
}

/**
 * One workspace's batch, shared by the public v2 command and Chat. Every target
 * keeps its admission checks and every email its own outcome.
 */
export const sendWorkspaceInvitationBatch = defineAuthorizedWorkspaceUseCase({
  operation: workspaceInvitationOperations.sendBatch,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: SendInvitationBatchInput
  }) => {
    if (input.workspaceIds.length === 0 || input.workspaceIds.length > MAX_INVITE_WORKSPACES)
      throw new WorkspaceInvitationError({ message: 'Invalid invitation batch size.', status: 400 })
    if (
      principal.kind === 'delegated' &&
      input.workspaceIds.some((id) => id !== principal.workspaceId)
    )
      throw new OrchestrationError(
        'forbidden',
        'Workspace invitation targets must stay within the delegated workspace'
      )
    return resolveActiveWorkspaceApplicationContext(input.workspaceIds[0])
  },
  authorizationOptions: { delegation: { audience: 'sim:settings', isWithinScope: () => true } },
  execute: ({ principal, input, request }) =>
    executeInvitationBatch(principal, input, workspaceInvitationOperations.sendBatch, request),
})

const organizationInvitationSendOperation = defineOrganizationOperation({
  id: 'organization_invitations.send_batch',
  contentDelivery: 'none',
  minimumRole: 'admin',
  capability: 'invitations.send',
  principalKinds: ['session', 'organization_delegated'],
  delegationAudience: 'sim:settings',
  delegatedServices: ['copilot'],
})

/** Organization delegation can invite members, but cannot grant workspace access. */
export const sendOrganizationInvitationBatch: OperationUseCase<
  typeof organizationInvitationSendOperation,
  SendInvitationBatchInput,
  SendInvitationBatchResult
> = {
  operation: organizationInvitationSendOperation,
  async execute({ principal, input, request }) {
    if (!input.organizationId || input.workspaceIds.length !== 0)
      throw new OrchestrationError(
        'forbidden',
        'Organization invitation delegation cannot grant workspace access'
      )
    await authorizeOrganizationOperation(principal, organizationInvitationSendOperation, {
      organizationId: input.organizationId,
    })
    return executeInvitationBatch(principal, input, organizationInvitationSendOperation, request)
  },
}
