import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import type {
  AuthorizedWorkspaceUseCaseContext,
  WorkspaceUseCaseAuditEntry,
} from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { notifyWorkspaceFilesChanged } from '@/lib/realtime/notify'
import {
  type ActiveWorkspaceFileContext,
  ContentVersionConflictError,
  deleteWorkspaceFile,
} from '@/lib/uploads/contexts/workspace/file-manager'
import { getFileMetadataByKey } from '@/lib/uploads/server/metadata'
import { defineAuthorizedWorkspaceFileUseCase } from '@/lib/workspace-files/application/authorized-workspace-file-use-case'
import {
  resolveActiveWorkspaceFileContext,
  type WorkspaceFileTargetInput,
} from '@/lib/workspace-files/application/file-context'
import { parseWorkspaceFileRevision } from '@/lib/workspace-files/application/file-revision'
import { fileOperations } from '@/lib/workspace-files/application/operations'

const logger = createLogger('DeleteWorkspaceFile')

interface DeleteWorkspaceFileInput extends WorkspaceFileTargetInput {
  /**
   * Refuse the delete (`conflict`) unless the file still holds exactly this content, as reported
   * by the `revision` an earlier read or write returned.
   */
  expectedRevision?: string
}

export interface DeleteWorkspaceFileResult {
  id: string
  workspaceId: string
  deleted: true
}

async function executeDeleteWorkspaceFile({
  input,
  context,
}: AuthorizedWorkspaceUseCaseContext<
  typeof fileOperations.delete,
  DeleteWorkspaceFileInput,
  ActiveWorkspaceFileContext
>): Promise<DeleteWorkspaceFileResult> {
  const expectedContentUpdatedAt = input.expectedRevision
    ? parseWorkspaceFileRevision(input.expectedRevision, context.fileId)
    : undefined
  try {
    await deleteWorkspaceFile(context.workspaceId, context.fileId, { expectedContentUpdatedAt })
  } catch (error) {
    if (error instanceof ContentVersionConflictError) {
      throw new OrchestrationError('conflict', error.message)
    }
    throw error
  }
  return { id: context.fileId, workspaceId: context.workspaceId, deleted: true }
}

const deleteLifecycle = {
  operation: fileOperations.delete,
  projectAudit: ({
    result,
  }: {
    result: DeleteWorkspaceFileResult
  }): WorkspaceUseCaseAuditEntry => ({
    action: AuditAction.FILE_DELETED,
    resourceType: AuditResourceType.FILE,
    resourceId: result.id,
    description: `Deleted workspace file ${result.id}`,
  }),
  async afterSuccess({
    principal,
    result,
  }: {
    principal: Principal
    result: DeleteWorkspaceFileResult
  }) {
    await notifyWorkspaceFilesChanged(result.workspaceId)
    logger.info('Deleted workspace file', {
      workspaceId: result.workspaceId,
      fileId: result.id,
      principalKind: principal.kind,
    })
  },
}

export const deleteWorkspaceFileOperation = defineAuthorizedWorkspaceFileUseCase({
  ...deleteLifecycle,
  resolveContext: ({ input }) => resolveActiveWorkspaceFileContext(input),
  execute: executeDeleteWorkspaceFile,
})

/**
 * The Files module file stored under `key`, for callers that only hold a storage key. Chat
 * uploads and files another resource owns share the `workspace/` prefix but are not Files
 * module files, so they are not found here.
 */
async function resolveWorkspaceFileContextByKey({
  input,
}: {
  input: { key: string }
}): Promise<ActiveWorkspaceFileContext> {
  const metadata = await getFileMetadataByKey(input.key, 'workspace')
  if (!metadata?.workspaceId) throw new OrchestrationError('not_found', 'File not found')
  return resolveActiveWorkspaceFileContext({
    fileId: metadata.id,
    assertedWorkspaceId: metadata.workspaceId,
  })
}

/**
 * Deletes a Files module file named by its storage key, exactly as deleting it by id does: the
 * row moves to Recently Deleted with its bytes kept, under the same capability and audit.
 */
export const deleteWorkspaceFileByKeyOperation = defineAuthorizedWorkspaceFileUseCase({
  ...deleteLifecycle,
  resolveContext: resolveWorkspaceFileContextByKey,
  execute: ({ principal, context, request }) =>
    executeDeleteWorkspaceFile({ principal, context, request, input: { fileId: context.fileId } }),
})
