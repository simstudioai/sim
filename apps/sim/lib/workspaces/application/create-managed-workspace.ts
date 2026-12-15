import { createHash } from 'node:crypto'
import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { member, permissionGroup, permissionGroupWorkspace, workspace } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getPostgresConstraintName, getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { and, asc, eq } from 'drizzle-orm'
import type {
  V2CreatedOrganizationWorkspace,
  V2CreateOrganizationWorkspaceBody,
} from '@/lib/api/contracts/v2/organizations'
import { defineAuthorizedOrganizationUseCase } from '@/lib/core/application/authorized-organization-use-case'
import { recordUseCaseAuditTx } from '@/lib/core/application/authorized-workspace-use-case'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import type { DbOrTx } from '@/lib/db/types'
import { organizationOperations } from '@/lib/organizations/application/operations'
import { acquirePermissionGroupOrgLock } from '@/lib/permission-groups/locks'
import { isOrganizationPermissionRegimeActive } from '@/lib/permission-groups/resolve.server'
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
  const { name, ownerUserId, permissionGroupId, context } = input
  /** Absent fields drop out, so a field added later leaves earlier requests' fingerprints alone. */
  return createHash('sha256')
    .update(JSON.stringify({ name, ownerUserId, permissionGroupId, context }))
    .digest('hex')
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
    .orderBy(asc(permissionGroupWorkspace.createdAt))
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

/** A permission group of the organization that can govern a chosen workspace. */
async function requireTargetablePermissionGroup(
  organizationId: string,
  permissionGroupId: string,
  executor: DbOrTx = db
): Promise<void> {
  const [group] = await executor
    .select({ isDefault: permissionGroup.isDefault })
    .from(permissionGroup)
    .where(
      and(
        eq(permissionGroup.id, permissionGroupId),
        eq(permissionGroup.organizationId, organizationId)
      )
    )
    .limit(1)
  if (!group) {
    throw new OrchestrationError(
      'validation',
      'permissionGroupId is not a permission group of this organization'
    )
  }
  if (group.isDefault) {
    throw new OrchestrationError(
      'validation',
      'The default permission group governs every workspace and cannot be named'
    )
  }
}

/**
 * Creates a team workspace on the organization's behalf: an organization owner or admin, or an
 * organization key with `workspaces:create`, names its owner and, optionally, the permission group
 * that governs it. The workspace, the owner's admin access, the group's target and the audit
 * record commit together. It is not subject to the default group's `workspace.create`, which
 * governs members creating their own, and only the organization's owners and admins can delete it.
 */
export const createManagedWorkspace = defineAuthorizedOrganizationUseCase({
  operation: organizationOperations.createWorkspace,
  async execute({
    principal,
    input,
    request,
  }: {
    principal: Principal
    input: CreateManagedWorkspaceInput
    request?: OrchestrationRequestContext
  }): Promise<CreateManagedWorkspaceResult> {
    const { organizationId, name, ownerUserId, permissionGroupId, context } = input
    const externalRef = context?.externalRef ?? null
    const requestFingerprint = fingerprintRequest(input)

    if (externalRef) {
      const existing = await findRequestedWorkspace(organizationId, externalRef, requestFingerprint)
      if (existing) return { workspace: existing, created: false }
    }

    /** After the replay, so a repeat still returns its workspace once the plan has lapsed. */
    if (!(await isOrganizationWorkspacePlanActive(organizationId))) {
      throw new ForbiddenOperationError(
        'ORGANIZATION_PLAN_REQUIRED',
        'Creating organization workspaces needs a Team or Enterprise plan'
      )
    }
    const [ownerMembership] = await db
      .select({ id: member.id })
      .from(member)
      .where(and(eq(member.organizationId, organizationId), eq(member.userId, ownerUserId)))
      .limit(1)
    if (!ownerMembership) {
      throw new OrchestrationError('validation', 'ownerUserId is not a member of this organization')
    }
    if (permissionGroupId) {
      if (!(await isOrganizationPermissionRegimeActive(organizationId))) {
        throw new ForbiddenOperationError(
          'ENTERPRISE_PLAN_REQUIRED',
          'Permission groups are available on the Enterprise plan'
        )
      }
      await requireTargetablePermissionGroup(organizationId, permissionGroupId)
    }

    let created: V2CreatedOrganizationWorkspace
    try {
      created = await db.transaction(async (tx) => {
        const { workspace: createdWorkspace } = await createWorkspaceWithProjectInTransaction(tx, {
          userId: ownerUserId,
          observedOrganizationId: organizationId,
          organizationId,
          name,
          workspaceMode: WORKSPACE_MODE.ORGANIZATION,
          /** Replaced by the organization owner under the creation lock. */
          billedAccountUserId: ownerUserId,
          /** The organization authorizes this, not the `workspace.create` capability. */
          governingPermissionGroupOrganizationId: null,
          organizationManaged: { externalRef, requestFingerprint },
        })

        if (permissionGroupId) {
          /** A leaf lock, taken after the creation locks; the plan and group are read again under it. */
          await acquirePermissionGroupOrgLock(tx, organizationId, {
            lockTimeoutAlreadyBounded: true,
          })
          if (!(await isOrganizationPermissionRegimeActive(organizationId, tx))) {
            throw new ForbiddenOperationError(
              'ENTERPRISE_PLAN_REQUIRED',
              'Permission groups are available on the Enterprise plan'
            )
          }
          await requireTargetablePermissionGroup(organizationId, permissionGroupId, tx)
          await tx.insert(permissionGroupWorkspace).values({
            id: generateId(),
            permissionGroupId,
            organizationId,
            workspaceId: createdWorkspace.id,
            createdAt: createdWorkspace.createdAt,
          })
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
      if (externalRef && code === '23505' && constraint === EXTERNAL_REF_UNIQUE_INDEX) {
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
