import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, permissionGroupWorkspace, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { getPostgresConstraintName, getPostgresErrorCode } from '@sim/utils/errors'
import { canonicalJson } from '@sim/utils/object'
import { and, eq } from 'drizzle-orm'
import type {
  V2CreatedOrganizationWorkspace,
  V2CreateOrganizationWorkspaceBody,
} from '@/lib/api/contracts/v2/organizations'
import { workspaceBudgetOperations } from '@/lib/billing/application/workspace-budgets/operations'
import { creditsToDollars } from '@/lib/billing/credits/conversion'
import { setWorkspaceBudget } from '@/lib/billing/organizations/workspace-budgets'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { recordUseCaseAuditTx } from '@/lib/core/application/authorized-workspace-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { requireOrganizationApiKeyScope } from '@/lib/core/application/organization-api-key-authorization'
import type { OrganizationContextFor } from '@/lib/core/application/organization-authorization'
import { isHosted } from '@/lib/core/config/env-flags'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { organizationOperations } from '@/lib/organizations/application/operations'
import { assertSeatClassAllowsWorkspaces } from '@/lib/organizations/members/seat-class'
import { standInPerson } from '@/lib/permission-groups/governed-subject'
import { linkNewWorkspaceToPermissionGroup } from '@/lib/permission-groups/group-manager'
import { captureServerEvent } from '@/lib/posthog/server'
import {
  createWorkspaceWithProjectInTransaction,
  emitWorkspaceCreatedPlatformEvent,
  WORKSPACE_USER_FK_CONSTRAINTS,
} from '@/lib/workspaces/create'
import {
  isOrganizationWorkspacePlanActive,
  WORKSPACE_MODE,
  WorkspaceCreationContextChangedError,
} from '@/lib/workspaces/policy'

const logger = createLogger('CreateManagedWorkspace')

const EXTERNAL_REF_UNIQUE_INDEX = 'workspace_organization_external_ref_unique'

type CreateManagedWorkspaceInput = V2CreateOrganizationWorkspaceBody & { organizationId: string }

interface CreateManagedWorkspaceResult {
  workspace: V2CreatedOrganizationWorkspace
  /** False when the call repeated an earlier one with the same `context.externalRef`. */
  created: boolean
}

/**
 * Fingerprint of everything the caller asked for, so a repeat with the same `externalRef` is told
 * apart from a different request that reuses it.
 */
function fingerprintRequest(input: CreateManagedWorkspaceInput): string {
  const { name, ownerUserId, permissionGroupId, creditLimit, context } = input
  /** An omitted field drops out of the JSON, so requests from before `creditLimit` keep their fingerprint. */
  return sha256Hex(canonicalJson({ name, ownerUserId, permissionGroupId, creditLimit, context }))
}

/**
 * The workspace an earlier call created for `externalRef`, or a conflict when that call asked for
 * something else or its workspace has been deleted. `undefined` when the reference is unused.
 */
async function findRequestedWorkspace(
  organizationId: string,
  externalRef: string,
  requestFingerprint: string,
  executor: DbOrTx = db
): Promise<V2CreatedOrganizationWorkspace | undefined> {
  const [existing] = await executor
    .select({
      id: workspace.id,
      name: workspace.name,
      ownerUserId: workspace.ownerId,
      externalRef: workspace.externalRef,
      requestFingerprint: workspace.externalRequestFingerprint,
      archivedAt: workspace.archivedAt,
      createdAt: workspace.createdAt,
    })
    .from(workspace)
    .where(
      and(eq(workspace.organizationId, organizationId), eq(workspace.externalRef, externalRef))
    )
    .limit(1)
  if (!existing) return undefined
  if (existing.requestFingerprint !== requestFingerprint) {
    throw new OrchestrationError(
      'conflict',
      'context.externalRef was already used for a different request in this organization'
    )
  }
  if (existing.archivedAt) {
    throw new OrchestrationError(
      'conflict',
      'The workspace created for this context.externalRef has been deleted'
    )
  }
  const [governingGroup] = await executor
    .select({ id: permissionGroupWorkspace.permissionGroupId })
    .from(permissionGroupWorkspace)
    .where(eq(permissionGroupWorkspace.workspaceId, existing.id))
    .limit(1)
  return {
    id: existing.id,
    name: existing.name,
    ownerUserId: existing.ownerUserId,
    permissionGroupId: governingGroup?.id ?? null,
    externalRef: existing.externalRef,
    createdAt: existing.createdAt.toISOString(),
  }
}

/**
 * Creates a team workspace on the organization's behalf: an organization owner or admin, or an
 * organization key with `workspaces:create`, names its owner and, optionally, the permission group
 * that governs it. The workspace, the owner's admin access, the group's target and the audit
 * record commit together. It is not subject to the default group's `workspace.create`, which
 * governs members creating their own, and only the organization's owners and admins can delete it.
 * A `creditLimit` sets the workspace's monthly credit budget in the same transaction; an
 * organization key sending one also needs the budget write's `usage-limits:write` scope.
 */
export const createManagedWorkspace = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.createWorkspace,
  async execute({
    principal,
    input,
    context: authority,
    request,
  }: {
    principal: Principal
    input: CreateManagedWorkspaceInput
    context: OrganizationContextFor<typeof organizationOperations.createWorkspace>
    request?: OrchestrationRequestContext
  }): Promise<CreateManagedWorkspaceResult> {
    const { organizationId, name, ownerUserId, permissionGroupId, creditLimit, context } = input
    if (creditLimit !== undefined) {
      if (!isHosted) {
        throw new OrchestrationError(
          'validation',
          'creditLimit is not available on this deployment: workspace credit budgets apply only on Sim-hosted plans'
        )
      }
      if (principal.kind === 'organization_api_key') {
        requireOrganizationApiKeyScope(principal, workspaceBudgetOperations.update)
      }
    }
    const externalRef = context?.externalRef ?? null
    const requestFingerprint = externalRef ? fingerprintRequest(input) : null

    if (externalRef && requestFingerprint) {
      const existing = await findRequestedWorkspace(organizationId, externalRef, requestFingerprint)
      if (existing) return { workspace: existing, created: false }
    }

    /**
     * After the replay, so a repeat still returns its workspace once the plan has lapsed. Both are
     * checked again under the creation lock; these give the clear refusals.
     */
    const [planActive, [ownerMembership]] = await Promise.all([
      isOrganizationWorkspacePlanActive(organizationId),
      db
        .select({ seatClass: member.seatClass })
        .from(member)
        .where(and(eq(member.organizationId, organizationId), eq(member.userId, ownerUserId)))
        .limit(1),
    ])
    if (!planActive) {
      throw new ForbiddenOperationError(
        'ORGANIZATION_PLAN_REQUIRED',
        'Creating organization workspaces needs a Team or Enterprise plan'
      )
    }
    if (!ownerMembership) {
      throw new OrchestrationError('validation', 'ownerUserId is not a member of this organization')
    }
    assertSeatClassAllowsWorkspaces(ownerMembership.seatClass)

    let created: V2CreatedOrganizationWorkspace
    try {
      created = await db.transaction(async (tx) => {
        const { workspace: createdWorkspace } = await createWorkspaceWithProjectInTransaction(tx, {
          subject: standInPerson(ownerUserId),
          observedOrganizationId: organizationId,
          organizationId,
          name,
          workspaceMode: WORKSPACE_MODE.ORGANIZATION,
          /** Replaced by the organization owner under the creation lock. */
          billedAccountUserId: ownerUserId,
          governingPermissionGroupOrganizationId: null,
          organizationGrant: { kind: 'managed', externalRef, requestFingerprint },
        })

        if (permissionGroupId) {
          await linkNewWorkspaceToPermissionGroup(tx, {
            organizationId,
            groupId: permissionGroupId,
            workspaceId: createdWorkspace.id,
          })
        }

        if (creditLimit !== undefined) {
          await setWorkspaceBudget(tx, {
            organizationId,
            workspaceId: createdWorkspace.id,
            limitDollars: creditsToDollars(creditLimit),
            setBy: 'userId' in authority ? authority.userId : null,
          })
          await recordUseCaseAuditTx(
            tx,
            {
              operation: organizationOperations.createWorkspace,
              workspaceId: createdWorkspace.id,
              organizationId,
              principal,
              request,
            },
            {
              action: AuditAction.WORKSPACE_USAGE_BUDGET_CHANGED,
              resourceType: AuditResourceType.WORKSPACE,
              resourceId: createdWorkspace.id,
              resourceName: name,
              description: `Set the workspace credit budget to ${creditLimit} credits per month`,
              metadata: { creditLimit, previousCreditLimit: null },
            }
          )
        }

        await recordUseCaseAuditTx(
          tx,
          {
            operation: organizationOperations.createWorkspace,
            workspaceId: createdWorkspace.id,
            organizationId,
            principal,
            request,
          },
          {
            action: AuditAction.WORKSPACE_CREATED,
            resourceType: AuditResourceType.WORKSPACE,
            resourceId: createdWorkspace.id,
            resourceName: name,
            description: `Created workspace "${name}" for the organization`,
            metadata: {
              name,
              workspaceMode: WORKSPACE_MODE.ORGANIZATION,
              managedByOrganization: true,
              ownerUserId,
              permissionGroupId: permissionGroupId ?? null,
              creditLimit: creditLimit ?? null,
              requestContext: context ?? null,
            },
          }
        )

        return {
          id: createdWorkspace.id,
          name,
          ownerUserId,
          permissionGroupId: permissionGroupId ?? null,
          externalRef,
          createdAt: createdWorkspace.createdAt.toISOString(),
        }
      })
    } catch (error) {
      const code = getPostgresErrorCode(error)
      const constraint = getPostgresConstraintName(error) ?? ''
      if (
        externalRef &&
        requestFingerprint &&
        code === '23505' &&
        constraint === EXTERNAL_REF_UNIQUE_INDEX
      ) {
        /** A concurrent call with the same reference committed first. */
        const existing = await findRequestedWorkspace(
          organizationId,
          externalRef,
          requestFingerprint
        )
        if (existing) return { workspace: existing, created: false }
      }
      if (
        error instanceof WorkspaceCreationContextChangedError ||
        (code === '23503' && WORKSPACE_USER_FK_CONSTRAINTS.has(constraint))
      ) {
        throw new OrchestrationError(
          'conflict',
          "The owner's membership or the organization's plan or ownership changed while the workspace was being created"
        )
      }
      throw error
    }

    logger.info('Created organization-managed workspace', {
      organizationId,
      workspaceId: created.id,
    })
    emitWorkspaceCreatedPlatformEvent({ workspaceId: created.id, userId: ownerUserId, name })
    captureServerEvent(
      ownerUserId,
      'workspace_created',
      {
        workspace_id: created.id,
        name,
        workspace_mode: WORKSPACE_MODE.ORGANIZATION,
        organization_id: organizationId,
      },
      { groups: { workspace: created.id } }
    )
    return { workspace: created, created: true }
  },
})
