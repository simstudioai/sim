import { AuditAction, AuditResourceType } from '@sim/audit'
import { createLogger } from '@sim/logger'
import { assertFolderInWorkspace, assertFolderMutable } from '@sim/platform-authz/workflow'
import { toStringOrNull } from '@sim/utils/coerce'
import { generateId } from '@sim/utils/id'
import { getValueAtPath } from '@sim/utils/object'
import {
  AdminOperationFailedError,
  type AdminUseCaseArgs,
  defineAdminUseCase,
} from '@/lib/admin/operation'
import { adminWorkflowOperations } from '@/lib/admin/workflows/operations'
import { requireAdminWorkspace } from '@/lib/admin/workspaces/records'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  parseWorkflowJson,
  unwrapWorkflowExportEnvelope,
} from '@/lib/workflows/operations/import-export'
import { createWorkflowWithState } from '@/lib/workflows/orchestration/workflow-lifecycle'
import { prepareWorkflowStateForPersistence } from '@/lib/workflows/persistence/prepare-state'
import { normalizeImportedVariables } from '@/lib/workflows/variables/parse'
import type { WorkflowState } from '@/stores/workflows/workflow/types'

const logger = createLogger('AdminWorkflowImport')

interface AdminWorkflowImportInput {
  workspaceId: string
  folderId?: string
  name?: string
  workflow: string | Record<string, unknown>
}

/**
 * Creates an imported workflow from parsed state: the same normalization the editor and the v1
 * import API run (without it a dangling edge trips the `workflow_edges` foreign key and a block
 * missing its backfilled columns lands unopenable), then an actorless create, since the caller is
 * a Sim operator restoring data, not a member of the target workspace whose permission group
 * would govern the write. Each created workflow is audited in its workspace.
 */
export async function createImportedWorkflow({
  workflowData,
  userId,
  workspaceId,
  folderId,
  name,
  description,
  audit,
}: {
  workflowData: WorkflowState
  userId: string
  workspaceId: string
  folderId: string | null
  name: string
  description: string
  audit: AdminUseCaseArgs<unknown>['audit']
}) {
  const { state: preparedState, warnings } = prepareWorkflowStateForPersistence(workflowData)
  if (warnings.length > 0) {
    logger.warn('Normalized imported workflow with warnings', { workflowName: name, warnings })
  }

  const workflowId = generateId()
  const created = await createWorkflowWithState({
    id: workflowId,
    userId,
    /** The operator picks the owner, who did not make this workflow. */
    ownerIsStandIn: true,
    workspaceId,
    folderId,
    name,
    description,
    variables: normalizeImportedVariables(workflowData.variables),
    state: { ...workflowData, ...preparedState },
    governance: { workspaceId: null, subjectUserId: null, subjectHoldsGrants: false },
  })
  if (created.success) {
    audit({
      workspaceId,
      action: AuditAction.WORKFLOW_CREATED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: workflowId,
      resourceName: created.workflow.name,
      description: `Admin API imported workflow "${created.workflow.name}"`,
      metadata: { folderId, source: 'admin_import' },
    })
  }
  return { workflowId, created }
}

/**
 * The name and description of a workflow in the full export payload, bare or inside the Admin
 * export response's `{ data }` envelope, or in raw state form.
 */
function extractWorkflowMetadata(
  workflowJson: unknown,
  overrideName?: string
): { name: string; description: string } {
  const defaults = {
    name: overrideName || 'Imported Workflow',
    description: 'Imported via Admin API',
  }
  const payload = unwrapWorkflowExportEnvelope(workflowJson)
  if (!payload || typeof payload !== 'object') return defaults
  const stringAt = (path: string) => toStringOrNull(getValueAtPath(payload, path))

  const name =
    overrideName ||
    stringAt('workflow.name') ||
    stringAt('state.metadata.name') ||
    stringAt('metadata.name') ||
    defaults.name
  const description =
    stringAt('workflow.description') ||
    stringAt('state.metadata.description') ||
    stringAt('metadata.description') ||
    defaults.description
  return { name, description }
}

function parseJsonOrNull(content: string): unknown {
  try {
    return JSON.parse(content)
  } catch {
    return null
  }
}

export const importAdminWorkflow = defineAdminUseCase(
  adminWorkflowOperations.import,
  async ({ input, audit }: AdminUseCaseArgs<AdminWorkflowImportInput>) => {
    const { workspaceId, folderId, name: overrideName } = input

    const workspaceData = await requireAdminWorkspace(workspaceId, { includeArchived: false })

    /**
     * Migration 0272 dropped the FK on `workflow.folder_id`, so nothing but this check stands
     * between the caller and a folder in another workspace or another resource's tree.
     * Ownership before lock state, mirroring `v1/workflows/import`: `assertFolderMutable` walks
     * the ancestor chain without filtering on workspace, so checking it first would let a caller
     * tell a locked foreign folder (423) from a nonexistent one (404).
     */
    if (folderId) await assertFolderInWorkspace(folderId, workspaceId)
    await assertFolderMutable(folderId ?? null)

    const workflowContent =
      typeof input.workflow === 'string' ? input.workflow : JSON.stringify(input.workflow)
    const { data: workflowData, errors } = parseWorkflowJson(workflowContent)
    if (!workflowData || errors.length > 0) {
      throw new OrchestrationError('validation', `Invalid workflow: ${errors.join(', ')}`)
    }

    const { name: workflowName, description: workflowDescription } = extractWorkflowMetadata(
      typeof input.workflow === 'string' ? parseJsonOrNull(input.workflow) : input.workflow,
      overrideName
    )

    const { workflowId, created } = await createImportedWorkflow({
      workflowData,
      userId: workspaceData.ownerId,
      workspaceId,
      folderId: folderId || null,
      name: workflowName,
      description: workflowDescription,
      audit,
    })
    if (!created.success) {
      throw new AdminOperationFailedError(`Failed to save workflow state: ${created.error}`)
    }

    return { workflowId, name: created.workflow.name, success: true as const }
  }
)
