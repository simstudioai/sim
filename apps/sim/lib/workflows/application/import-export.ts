import { AuditAction, AuditResourceType } from '@sim/audit'
import { resolvePrincipalAttribution } from '@sim/auth/principal'
import { capabilityGovernedPrincipalUserId, ForbiddenOperationError } from '@/lib/core/application'
import type { OrchestrationErrorCode } from '@/lib/core/orchestration/types'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { generateRequestId } from '@/lib/core/utils/request'
import { MAX_FOLDERS_PER_WORKSPACE } from '@/lib/folders/constants'
import { loadActiveFolderPathIndex } from '@/lib/folders/queries'
import { principalHoldsGrants } from '@/lib/permission-groups/governed-subject'
import { notifyWorkspaceWorkflowsChanged } from '@/lib/realtime/notify'
import { defineAuthorizedWorkflowUseCase } from '@/lib/workflows/application/authorized-workflow-use-case'
import { withWorkflowBlockScope } from '@/lib/workflows/application/block-scope'
import { resolveActiveWorkflowApplicationContext } from '@/lib/workflows/application/context'
import {
  resolveWorkflowFolderPath,
  workflowFolderPathForId,
} from '@/lib/workflows/application/folders'
import { WorkflowImportError } from '@/lib/workflows/application/import-error'
import { applyMappedWorkflowImport } from '@/lib/workflows/application/mapped-import'
import { workflowOperations } from '@/lib/workflows/application/operations'
import {
  buildWorkflowExportPayload,
  type WorkflowExportPayload,
} from '@/lib/workflows/operations/export-workflow'
import {
  type ImportedWorkflow,
  importWorkflowIntoWorkspaceTransition,
} from '@/lib/workflows/operations/import-workflow'
import type { MappedImportOptions } from '@/lib/workflows/references/import-plan'
import { resolveActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'
import type { WorkspaceOperationReport } from '@/lib/workspaces/operations/receipts'

export interface ImportWorkflowInput extends MappedImportOptions {
  requestId?: string
  previewFingerprint?: string
  workspaceId: string
  folderPath?: string
  name?: string
  description?: string
  workflow: string | Record<string, unknown>
}

export type ImportWorkflowOutcome = {
  operation?: WorkspaceOperationReport
  folderPath: string
} & (
  | { workflow: ImportedWorkflow; replayed?: boolean }
  | {
      /** Older durable receipts did not record the committed block summary. */
      workflow: Omit<ImportedWorkflow, 'blocks'> & { blocks?: undefined }
      replayed: true
    }
)

export type ImportWorkflowResult = ImportWorkflowOutcome & {
  /** Legacy import warnings; mapped imports validate required bindings before committing. */
  warnings: string[]
}

export interface ExportWorkflowInput {
  includeReferences?: boolean
  workflowId: string
  /** Keep workspace-scoped bindings for a same-workspace round trip; secrets are cleared either way. */
  includeWorkspaceBindings?: boolean
}

export interface ExportWorkflowResult {
  payload: WorkflowExportPayload
  folderPath: string
}

function importErrorCode(status: number): OrchestrationErrorCode {
  if (status === 400) return 'validation'
  if (status === 404) return 'not_found'
  if (status === 403) return 'forbidden'
  if (status === 409) return 'conflict'
  if (status === 423) return 'locked'
  return 'internal'
}

export const importWorkflow = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.import,
  resolveContext: ({ input }: { input: ImportWorkflowInput }) =>
    resolveActiveWorkspaceApplicationContext(input.workspaceId),
  async execute({ principal, input, context }): Promise<ImportWorkflowResult> {
    if (
      input.mappings !== undefined ||
      input.bindings !== undefined ||
      input.dependentValues !== undefined ||
      input.previewFingerprint !== undefined ||
      input.requestId !== undefined
    ) {
      const result = await applyMappedWorkflowImport(principal, input, context)
      return { ...result, warnings: [] }
    }
    const resolution = await resolveWorkflowFolderPath(context.workspaceId, input.folderPath ?? '/')

    const attribution = resolvePrincipalAttribution(principal, {
      workspaceBillingOwnerUserId: context.billedAccountUserId,
    })
    const capabilityUserId = capabilityGovernedPrincipalUserId(principal)
    const result = await importWorkflowIntoWorkspaceTransition({
      workspaceId: context.workspaceId,
      folderId: resolution.folderId ?? undefined,
      name: input.name,
      description: input.description,
      workflow: input.workflow,
      userId: attribution.attributedUserId,
      ownerIsStandIn: attribution.isStandIn,
      capabilityUserId,
      capabilityHoldsGrants:
        capabilityUserId !== null && principalHoldsGrants(principal, capabilityUserId),
      requestId: generateRequestId(),
    })
    if (!result.success) {
      if (result.detailCode) throw new ForbiddenOperationError(result.detailCode, result.error)
      throw new WorkflowImportError(importErrorCode(result.status), result.error, result.details)
    }
    return {
      workflow: result.workflow,
      folderPath: workflowFolderPathForId(resolution.index, result.workflow.folderId),
      warnings: result.warnings,
    }
  },
  projectAudit({ result }) {
    if (result.replayed) return []
    return {
      action: AuditAction.WORKFLOW_CREATED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: result.workflow.id,
      resourceName: result.workflow.name,
      description: `Created workflow "${result.workflow.name}"`,
      metadata: {
        name: result.workflow.name,
        description: result.workflow.description || undefined,
        workspaceId: result.workflow.workspaceId,
        folderId: result.workflow.folderId || undefined,
        sortOrder: result.workflow.sortOrder,
        blocksCount: result.workflow.blocks.length,
      },
    }
  },
  afterSuccess: ({ result }) =>
    result.operation ? undefined : notifyWorkspaceWorkflowsChanged(result.workflow.workspaceId),
})

export const exportWorkflow = defineAuthorizedWorkflowUseCase({
  operation: workflowOperations.export,
  resolveContext: ({ input }: { input: ExportWorkflowInput }) =>
    resolveActiveWorkflowApplicationContext({ workflowId: input.workflowId }),
  async execute({ context, input }): Promise<ExportWorkflowResult> {
    /** Without the custom blocks in scope, the inputs of one used as an agent tool read as unknown and are cleared. */
    const payload = await withWorkflowBlockScope(context, () =>
      buildWorkflowExportPayload(context.workflow, {
        includeReferences: input.includeReferences,
        includeWorkspaceBindings: input.includeWorkspaceBindings === true,
      })
    )
    if (!payload) throw new OrchestrationError('not_found', 'Workflow state not found')
    const folderIndex = await loadActiveFolderPathIndex(
      context.workspaceId,
      'workflow',
      undefined,
      { maxRows: MAX_FOLDERS_PER_WORKSPACE }
    )
    return {
      payload,
      folderPath: workflowFolderPathForId(folderIndex, context.workflow.folderId),
    }
  },
  projectAudit({ input, context, result }) {
    return {
      action: AuditAction.WORKFLOW_EXPORTED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: context.workflow.id,
      resourceName: context.workflow.name,
      description: `Exported workflow "${context.workflow.name}"`,
      metadata: {
        workspaceId: context.workspaceId,
        folderPath: result.folderPath,
        blocksCount: Object.keys(result.payload.state.blocks).length,
        edgesCount: result.payload.state.edges.length,
        includeWorkspaceBindings: input.includeWorkspaceBindings === true,
      },
    }
  },
})
