import type { PrincipalActor } from '@sim/auth/principal'
import { isRecordLike } from '@sim/utils/object'
import {
  OrchestrationError,
  type OrchestrationRequestContext,
} from '@/lib/core/orchestration/types'
import type { OutboxHandler } from '@/lib/core/outbox/service'
import { PlatformEvents } from '@/lib/core/telemetry'
import type { DbTransaction } from '@/lib/db/types'
import {
  DIRECT_GRANT_EMAIL_EVENT_TYPE,
  type DirectGrantEmailPayload,
} from '@/lib/invitations/direct-grant-event'
import { sendWorkspaceAddedEmail } from '@/lib/invitations/send'
import { captureServerEvent } from '@/lib/posthog/server'
import {
  reconcileWorkspacePermissionCredentials,
  withWorkspacePermissionTransaction,
} from '@/lib/workspaces/permissions/management-store'
import {
  acquireWorkspaceMembershipLocks,
  type SetWorkspaceMembershipResult,
  setWorkspaceMembershipTx,
} from '@/lib/workspaces/permissions/membership-store'
import {
  getWorkspaceWithOwner,
  type PermissionType,
  type WorkspaceWithOwner,
} from '@/lib/workspaces/permissions/utils'
import type { WorkspaceInvitePolicy } from '@/lib/workspaces/policy'

export type DirectGrantOutcome =
  | { outcome: 'added'; permission: PermissionType }
  | { outcome: 'updated'; permission: PermissionType; previousPermission: PermissionType }
  | { outcome: 'unchanged'; permission: PermissionType }

export class DirectGrantContextChangedError extends Error {
  constructor() {
    super('Workspace or organization membership changed before access could be granted')
    this.name = 'DirectGrantContextChangedError'
  }
}

export interface GrantWorkspaceAccessDirectlyInput {
  /** Registered user receiving access. */
  userId: string
  workspaceId: string
  workspaceName: string
  permission: PermissionType
  /** Organization that owns the workspace. */
  organizationId: string
  actorId: string
  actorName: string
  actorEmail?: string | null
  /** Audit attribution may differ from the authorized product actor for admin tooling. */
  auditActor?: {
    id: string | null
    name: string
    email: string | null
    metadata?: { actor: PrincipalActor; operation: string }
  }
  request?: OrchestrationRequestContext
  /** Correlates durable notification delivery with a parent Admin operation. */
  sourceOperationId?: string
  /** Makes the semantic audit recoverable when the caller itself is durable. */
  auditOperationId?: string
  /**
   * Revalidates application admission under canonical locks and returns the current policy.
   * `admission` says whether the write adds a member directly or sends an invitation.
   */
  validateLockedWorkspace?: (
    tx: DbTransaction,
    workspace: WorkspaceWithOwner,
    admission: 'add' | 'invite'
  ) => Promise<WorkspaceInvitePolicy>
}

/**
 * Adds an existing member of the workspace's organization to it at `permission`, or raises them
 * to it, without an invitation or acceptance step, and emails them that they were added. Stronger
 * access is kept. The inviter must be an admin of the workspace; the write, its audit record and
 * the email share one transaction through the workspace membership store.
 */
export async function grantWorkspaceAccessDirectly(
  input: GrantWorkspaceAccessDirectlyInput
): Promise<DirectGrantOutcome> {
  const auditActor = input.auditActor ?? {
    id: input.actorId,
    name: input.actorName,
    email: input.actorEmail ?? null,
  }
  const validateLockedWorkspace = input.validateLockedWorkspace
  let result: SetWorkspaceMembershipResult
  try {
    result = await withWorkspacePermissionTransaction(input.workspaceId, async (tx) =>
      setWorkspaceMembershipTx(
        tx,
        await acquireWorkspaceMembershipLocks(tx, {
          workspaceId: input.workspaceId,
          organizationId: input.organizationId,
          userId: input.userId,
        }),
        {
          workspaceId: input.workspaceId,
          organizationId: input.organizationId,
          userId: input.userId,
          role: input.permission,
          mode: 'raise',
          actor: { kind: 'user', userId: input.actorId },
          audit: {
            actor: auditActor,
            metadata: { ...input.auditActor?.metadata, workspaceName: input.workspaceName },
            ...(input.auditOperationId
              ? {
                  idempotencyKey: `${input.auditOperationId}:workspace-access:${input.workspaceId}:${input.userId}`,
                }
              : {}),
            request: input.request,
          },
          notify: {
            inviterName: input.actorName,
            workspaceName: input.workspaceName,
            sourceOperationId: input.sourceOperationId,
          },
          validateLocked: validateLockedWorkspace
            ? async (lockedTx) => {
                const workspaceRow = await getWorkspaceWithOwner(input.workspaceId, {
                  executor: lockedTx,
                })
                if (!workspaceRow) throw new DirectGrantContextChangedError()
                await validateLockedWorkspace(lockedTx, workspaceRow, 'add')
              }
            : undefined,
        }
      )
    )
  } catch (error) {
    /** The workspace left the organization, or the invitee did. */
    if (error instanceof OrchestrationError && error.code === 'not_found')
      throw new DirectGrantContextChangedError()
    throw error
  }

  if (result.outcome === 'unchanged') return { outcome: 'unchanged', permission: result.role }
  await reconcileWorkspacePermissionCredentials(input.workspaceId, input.userId)
  if (result.outcome === 'added') {
    try {
      PlatformEvents.workspaceMemberAdded({
        workspaceId: input.workspaceId,
        addedBy: input.actorId,
        addedUserId: input.userId,
        role: result.role,
      })
    } catch {
      /** Telemetry must not fail the grant. */
    }
  }
  captureServerEvent(
    input.actorId,
    result.outcome === 'changed' ? 'workspace_member_role_changed' : 'workspace_member_added',
    {
      workspace_id: input.workspaceId,
      ...(result.outcome === 'changed' ? { new_role: result.role } : { member_role: result.role }),
    },
    { groups: { workspace: input.workspaceId } }
  )
  return result.outcome === 'added'
    ? { outcome: 'added', permission: result.role }
    : {
        outcome: 'updated',
        permission: result.role,
        previousPermission: result.previousRole ?? result.role,
      }
}

const sendDirectGrantEmail: OutboxHandler = async (rawPayload) => {
  if (
    !isRecordLike(rawPayload) ||
    typeof rawPayload.email !== 'string' ||
    typeof rawPayload.inviterName !== 'string' ||
    typeof rawPayload.workspaceId !== 'string' ||
    typeof rawPayload.workspaceName !== 'string'
  ) {
    throw new Error('Invalid workspace-added email payload')
  }
  const payload: DirectGrantEmailPayload = {
    email: rawPayload.email,
    inviterName: rawPayload.inviterName,
    workspaceId: rawPayload.workspaceId,
    workspaceName: rawPayload.workspaceName,
  }
  const result = await sendWorkspaceAddedEmail({
    email: payload.email,
    inviterName: payload.inviterName,
    workspaceId: payload.workspaceId,
    workspaceName: payload.workspaceName,
  })
  if (!result.success) {
    throw new Error(result.error || 'Failed to send workspace-added email')
  }
}

export const directGrantOutboxHandlers = {
  [DIRECT_GRANT_EMAIL_EVENT_TYPE]: sendDirectGrantEmail,
} as const
