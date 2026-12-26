import {
  isUserCredentialPrincipal,
  type Principal,
  requirePrincipalSubjectUserId,
  resolvePrincipalAuditAttribution,
} from '@sim/auth/principal'
import { db } from '@sim/db'
import { type MemberSeatClass, user } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { isSearchOnlySeat } from '@sim/platform-authz/predicates'
import { normalizeEmail } from '@sim/utils/string'
import { eq } from 'drizzle-orm'
import {
  fileWorkspaceMembershipRequest,
  findInvitee,
  notInOrganizationRefusal,
} from '@/lib/access-requests/application/membership-requests'
import {
  InvitationApprovalChangedError,
  lockInvitationApprovalGroups,
  needsInvitationApproval,
  readInvitationApproval,
} from '@/lib/access-requests/invitation-approval'
import {
  type ApplicationOperation,
  assertOperationPrincipal,
  defineAuthorizedWorkspaceUseCase,
  ForbiddenOperationError,
  type OperationUseCase,
} from '@/lib/core/application'
import {
  authorizeOrganizationAttempt,
  withRefusalAudit,
} from '@/lib/core/application/attempt-authorization'
import { withExemptionAudit } from '@/lib/core/application/exemption-audit'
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
import type { GrantWorkspaceAccessDirectlyInput } from '@/lib/invitations/direct-grant'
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
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { InvitationsNotAllowedError } from '@/lib/permission-groups/permission-check'
import {
  type ActiveWorkspaceApplicationContext,
  resolveActiveWorkspaceApplicationContext,
} from '@/lib/workspaces/application/context'
import {
  getWorkspaceWithOwner,
  hasWorkspaceAdminAccess,
  type WorkspaceWithOwner,
} from '@/lib/workspaces/permissions/utils'
import { getWorkspaceInvitePolicy } from '@/lib/workspaces/policy'

const logger = createLogger('InvitationBatch')

export interface SendInvitationBatchInput {
  workspaceIds: string[]
  organizationId?: string
  emails: string[]
  permission?: 'admin' | 'write' | 'read'
  membership?: InvitationMembership
  /** Only for an organization invitation, one with no workspaces. Defaults to `platform`. */
  seatClass?: MemberSeatClass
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

/** A workspace where the inviter's group requires invitation approval. */
interface ApprovalWorkspace {
  workspaceId: string
  organizationId: string
  workspaceName: string
}

/**
 * Splits off the workspaces where the inviter's group requires invitation approval, and says
 * whether the inviter approves such requests themselves. Checks the inviter is an admin of each
 * one before saying anything about it, as sending an invitation does.
 */
async function selectApprovalWorkspaces(
  inviterId: string,
  workspaceIds: readonly string[]
): Promise<{ workspaces: ApprovalWorkspace[]; inviterIsApprover: boolean }> {
  const approval: ApprovalWorkspace[] = []
  let inviterIsApprover = false
  for (const workspaceId of workspaceIds) {
    /** A missing workspace reads as needing no approval; the invitation path reports it. */
    const { organizationId, groupRequires, isApprover } = await readInvitationApproval(
      inviterId,
      workspaceId
    )
    if (!organizationId || !groupRequires) continue
    const workspaceDetails = await getWorkspaceWithOwner(workspaceId)
    if (!workspaceDetails || !(await hasWorkspaceAdminAccess(inviterId, workspaceId)))
      throw new WorkspaceInvitationError({
        message: 'You need admin permissions to invite users',
        status: 403,
      })
    approval.push({ workspaceId, organizationId, workspaceName: workspaceDetails.name })
    inviterIsApprover = isApprover
  }
  return { workspaces: approval, inviterIsApprover }
}

/**
 * What one invitation does in the batch: an ordinary invitation over some workspaces (none for an
 * organization invitation), which adds an existing member directly, a membership request in an
 * approval workspace, or a refusal.
 */
type InvitationRoute =
  | { kind: 'invite' }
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
  return withExemptionAudit({ principal, operation }, async () => {
    const actorId = requirePrincipalSubjectUserId(principal)
    const actorHoldsGrants = principalHoldsGrants(principal, actorId)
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
    if (!organizationOnly && isSearchOnlySeat(input.seatClass)) {
      throw new WorkspaceInvitationError({
        message:
          'Search-only members can’t be added to workspaces. Invite them without a workspace.',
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
        const { organizationId } = input
        const target = { workspaceId: null, organizationId }
        await withRefusalAudit({ principal, operation, target }, () =>
          authorizeOrganizationOperation(principal, invitationAuthorityOperations.organization, {
            organizationId,
          })
        )
      }
      for (const [workspaceId, context] of credentialContexts) {
        const target = { workspaceId, organizationId: context.workspaceOrganizationId }
        await withRefusalAudit({ principal, operation, target }, async () => {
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
            { grants: actorHoldsGrants, organizationId: context.workspaceOrganizationId },
            db
          )
        })
      }
    }
    await authorizeCredential()
    const { workspaces: approvalWorkspaces, inviterIsApprover } = await selectApprovalWorkspaces(
      actorId,
      workspaceIds
    )
    if (approvalWorkspaces.length > 0 && isInvitationsDisabled)
      throw new InvitationsNotAllowedError()
    const approvalWorkspaceIds = approvalWorkspaces.map((target) => target.workspaceId)
    /** An approver invites over every workspace; anyone else's approval workspaces take requests. */
    const invitedWorkspaceIds = inviterIsApprover
      ? workspaceIds
      : workspaceIds.filter((workspaceId) => !approvalWorkspaceIds.includes(workspaceId))
    const approvalOrganizationId = approvalWorkspaces[0]?.organizationId ?? null
    const [inviter] = await db
      .select({ name: user.name, email: user.email })
      .from(user)
      .where(eq(user.id, actorId))
      .limit(1)
    if (!inviter)
      throw new WorkspaceInvitationError({ message: 'Authenticated user not found.', status: 401 })
    const inviterName = inviter.name || inviter.email || 'A user'
    const attribution = resolvePrincipalAuditAttribution(principal)
    const identity = {
      inviterId: actorId,
      inviterHoldsGrants: actorHoldsGrants,
      inviterName,
      inviterEmail: inviter.email,
      ...(principal.kind !== 'session'
        ? {
            auditActor: {
              id: attribution.actorId,
              name: attribution.actorName ?? inviterName,
              email: attribution.actorId ? inviter.email : null,
              metadata: {
                actor: attribution.actor,
                operation: operation.id,
              },
            },
          }
        : {}),
    }
    const organizationContext =
      organizationOnly && input.organizationId
        ? await prepareOrganizationInvitationContext({
            ...identity,
            organizationId: input.organizationId,
          })
        : null
    /** Prepared up front, so a refusal in any invited workspace refuses the batch. */
    const workspaceContext =
      invitedWorkspaceIds.length === 0
        ? null
        : await prepareWorkspaceInvitationContext({
            ...identity,
            workspaceIds: invitedWorkspaceIds,
            sendCheckedOnWrite: inviterIsApprover ? approvalWorkspaceIds : [],
          }).catch((error: unknown) => {
            if (isUserCredentialPrincipal(principal) && error instanceof WorkspaceInvitationError) {
              if (error.status === 403) {
                throw new ForbiddenOperationError(
                  error.upgradeRequired
                    ? 'ORGANIZATION_PLAN_REQUIRED'
                    : 'INSUFFICIENT_WORKSPACE_ROLE',
                  error.message
                )
              }
              if (error.status === 404)
                throw new OrchestrationError('not_found', 'Workspace not found')
            }
            throw error
          })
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
     * Rechecks admission in each write transaction: the inviter's authority for a credential caller,
     * invitation approval, the send capability, and the workspace's invite policy. Approval must not
     * have started applying to the inviter since the batch chose this path. An approver adding a
     * member where approval applies needs no send capability; every invitation does.
     */
    const lockedWorkspaceCheck =
      (
        organizationId: string | null
      ): GrantWorkspaceAccessDirectlyInput['validateLockedWorkspace'] =>
      async (tx, workspace, admission) => {
        if (workspace.organizationId !== organizationId) {
          throw new WorkspaceInvitationError({
            message:
              'A selected workspace changed organizations. Review the selection and try again.',
            status: 409,
          })
        }
        await authorizeLockedCredential(tx, workspace)
        /** Every advisory lock of the write is already held; the group lock is the leaf. */
        await lockInvitationApprovalGroups(tx, [workspace.id])
        const approval = await readInvitationApproval(actorId, workspace.id, { executor: tx })
        if (needsInvitationApproval(approval)) throw new InvitationApprovalChangedError()
        if (admission === 'invite' || !approval.groupRequires)
          await assertWorkspaceCapability(
            actorId,
            workspace.id,
            'invitations.send',
            { grants: actorHoldsGrants, organizationId: workspace.organizationId },
            tx
          )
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
        if (invitation.outcome === 'added') result.added.push(invitation.email)
      } else {
        result.successful.push(invitation.email)
      }
      result.invitations.push(invitation)
    }
    const permission = input.permission ?? 'read'
    /** Where each email goes, decided once from the workspaces and whether they belong. */
    const routeEmail = async (normalizedEmail: string): Promise<InvitationRoute[]> => {
      const invited: InvitationRoute[] =
        organizationOnly || workspaceContext ? [{ kind: 'invite' }] : []
      if (!approvalOrganizationId || inviterIsApprover) return invited
      const invitee = await findInvitee(normalizedEmail, approvalOrganizationId)
      if (!invitee?.organizationRole)
        return [{ kind: 'refuse', error: notInOrganizationRefusal(normalizedEmail) }, ...invited]
      return [
        ...approvalWorkspaces.map((workspace): InvitationRoute => ({
          kind: 'request',
          workspace,
          inviteeId: invitee.id,
        })),
        ...invited,
      ]
    }
    const sendInvitation = async (email: string) => {
      if (!workspaceContext) {
        if (!organizationContext) throw new Error('Invitation batch has no authorized context')
        return createOrganizationInvitation.execute({
          principal,
          input: {
            organizationId: organizationContext.organizationId,
            email,
            role: input.membership === 'admin' ? 'admin' : 'member',
            seatClass: input.seatClass,
          },
          request,
        })
      }
      return createWorkspaceInvitation({
        context: workspaceContext,
        email,
        permission: input.permission,
        membership: input.membership,
        request,
        validateLockedWorkspace: lockedWorkspaceCheck(workspaceContext.organizationId),
        coveredIsUnchanged: inviterIsApprover && approvalWorkspaces.length > 0,
      })
    }
    const runRoute = async (route: InvitationRoute, email: string, normalizedEmail: string) => {
      switch (route.kind) {
        case 'refuse':
          result.failed.push({ email: normalizedEmail, error: route.error })
          return
        case 'invite':
          recordInvitation(await sendInvitation(email))
          return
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
  })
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
    await authorizeOrganizationAttempt(principal, organizationInvitationSendOperation, {
      organizationId: input.organizationId,
    })
    return executeInvitationBatch(principal, input, organizationInvitationSendOperation, request)
  },
}
