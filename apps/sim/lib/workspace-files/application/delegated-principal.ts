import type { DelegatedPrincipal, Principal } from '@sim/auth/principal'
import { WORKSPACE_FILES_DELEGATION_AUDIENCE } from '@/lib/workspace-files/application/authorization'

const WORKSPACE_FILE_DELEGATION_TTL_MS = 5 * 60 * 1000

export interface WorkspaceFileDelegationInput {
  serviceId: 'executor'
  subjectUserId: string
  workspaceId: string
  delegationId: string
  fileId?: string
  chatId?: string
  executionId?: string
}

/** Binds a trusted service execution to the shared workspace-file principal shape. */
export function createWorkspaceFileDelegatedPrincipal(
  input: WorkspaceFileDelegationInput
): DelegatedPrincipal {
  if (!input.subjectUserId || !input.workspaceId || !input.delegationId) {
    throw new Error('Workspace file delegation requires subject, workspace, and delegation IDs')
  }
  const issuedAt = new Date()
  return {
    kind: 'delegated',
    serviceId: input.serviceId,
    subjectUserId: input.subjectUserId,
    workspaceId: input.workspaceId,
    delegationId: input.delegationId,
    audience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
    issuedAt,
    expiresAt: new Date(issuedAt.getTime() + WORKSPACE_FILE_DELEGATION_TTL_MS),
    resourceScope: {
      ...(input.fileId ? { fileId: input.fileId } : {}),
      ...(input.chatId ? { chatId: input.chatId } : {}),
      ...(input.executionId ? { executionId: input.executionId } : {}),
    },
  }
}

export interface RebindWorkspaceFileDelegationInput {
  principal: DelegatedPrincipal
  workspaceId: string
  delegationId: string
  fileId?: string
  chatId?: string
  executionId?: string
}

/** Rebinds an already-authorized service principal without changing its workflow actor. */
export function rebindWorkspaceFileDelegatedPrincipal(
  input: RebindWorkspaceFileDelegationInput
): DelegatedPrincipal {
  if (input.principal.workspaceId !== input.workspaceId || !input.delegationId) {
    throw new Error('Workspace file delegation does not match its authorized workspace')
  }
  const issuedAt = new Date()
  return {
    ...input.principal,
    workspaceId: input.workspaceId,
    delegationId: input.delegationId,
    audience: WORKSPACE_FILES_DELEGATION_AUDIENCE,
    issuedAt,
    expiresAt: new Date(
      Math.min(
        input.principal.expiresAt.getTime(),
        issuedAt.getTime() + WORKSPACE_FILE_DELEGATION_TTL_MS
      )
    ),
    resourceScope: {
      ...(input.fileId ? { fileId: input.fileId } : {}),
      ...(input.chatId ? { chatId: input.chatId } : {}),
      ...(input.executionId ? { executionId: input.executionId } : {}),
    },
  }
}

/**
 * A delegated caller arrives with its calling use case's audience (`sim:tool-execution`),
 * but workspace-file use cases admit only `sim:workspace-files`; they still check the
 * subject's access. A delegation for another workspace is left for them to refuse.
 */
export function bindWorkspaceFilePrincipal(
  principal: Principal,
  workspaceId: string,
  requestId: string
): Principal {
  if (
    principal.kind !== 'delegated' ||
    principal.audience === WORKSPACE_FILES_DELEGATION_AUDIENCE ||
    principal.workspaceId !== workspaceId
  ) {
    return principal
  }
  const scope = principal.resourceScope
  return rebindWorkspaceFileDelegatedPrincipal({
    principal,
    workspaceId,
    delegationId: `file-tool:${requestId}`,
    fileId: scope?.fileId,
    chatId: scope?.chatId,
    executionId: scope?.executionId,
  })
}
