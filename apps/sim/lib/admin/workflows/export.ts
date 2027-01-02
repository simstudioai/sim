import { AuditAction, AuditResourceType } from '@sim/audit'
import { db } from '@sim/db'
import { workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import type { Edge } from '@xyflow/react'
import { eq, inArray, type InferSelectModel } from 'drizzle-orm'
import JSZip from 'jszip'
import { type AdminUseCaseArgs, defineAdminUseCase } from '@/lib/admin/operation'
import { adminWorkflowOperations } from '@/lib/admin/workflows/operations'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  sanitizePathSegment,
  type WorkflowExportData,
} from '@/lib/workflows/operations/import-export'
import { loadWorkflowFromNormalizedTables } from '@/lib/workflows/persistence/utils'
import { parseWorkflowVariables } from '@/lib/workflows/variables/parse'
import type { BlockState, Loop, Parallel } from '@/stores/workflows/workflow/types'

const logger = createLogger('AdminWorkflowExport')

/** The raw, unsanitized stored state an Admin export carries for backup and restore. */
export type WorkflowExportState = {
  blocks: Record<string, BlockState>
  edges: Edge[]
  loops: Record<string, Loop>
  parallels: Record<string, Parallel>
  metadata?: {
    name?: string
    description?: string
    exportedAt?: string
  }
  variables?: ReturnType<typeof parseWorkflowVariables>
}

type WorkflowExportPayload = {
  version: '1.0'
  exportedAt: string
  workflow: {
    id: string
    name: string
    description: string | null
    workspaceId: string | null
    folderId: string | null
  }
  state: WorkflowExportState
}

export interface FolderExportPayload {
  id: string
  name: string
  parentId: string | null
}

type WorkflowRow = InferSelectModel<typeof workflow>

/**
 * The workflow's stored state stamped with its export metadata, or `null` when it has no
 * normalized state to export.
 */
async function loadWorkflowExportState(
  row: Pick<WorkflowRow, 'id' | 'name' | 'description' | 'variables'>
): Promise<WorkflowExportState | null> {
  const normalizedData = await loadWorkflowFromNormalizedTables(row.id)
  if (!normalizedData) return null
  return {
    blocks: normalizedData.blocks,
    edges: normalizedData.edges,
    loops: normalizedData.loops,
    parallels: normalizedData.parallels,
    metadata: {
      name: row.name,
      description: row.description ?? undefined,
      exportedAt: new Date().toISOString(),
    },
    variables: parseWorkflowVariables(row.variables),
  }
}

/**
 * Each row paired with its export state, in order. A row with no stored state is skipped, and
 * one whose state fails to load is logged and skipped.
 */
export async function loadWorkflowExports<
  R extends Pick<WorkflowRow, 'id' | 'name' | 'description' | 'variables'>,
>(rows: readonly R[]): Promise<Array<{ row: R; state: WorkflowExportState }>> {
  const loaded: Array<{ row: R; state: WorkflowExportState }> = []
  for (const row of rows) {
    try {
      const state = await loadWorkflowExportState(row)
      if (!state) {
        logger.warn('Skipping workflow without normalized data', { workflowId: row.id })
        continue
      }
      loaded.push({ row, state })
    } catch (error) {
      logger.error('Failed to load workflow for export', { error, workflowId: row.id })
    }
  }
  return loaded
}

/** Exported workflows as the entries `exportWorkspaceToZip` and `exportFolderToZip` write. */
export function toZipWorkflowEntries(
  entries: ReadonlyArray<{
    workflow: { id: string; name: string; description: string | null; folderId: string | null }
    state: WorkflowExportState
  }>
): WorkflowExportData[] {
  return entries.map((entry) => ({
    workflow: {
      id: entry.workflow.id,
      name: entry.workflow.name,
      description: entry.workflow.description ?? undefined,
      folderId: entry.workflow.folderId,
    },
    state: entry.state,
    variables: entry.state.variables,
  }))
}

/** `<name>-<YYYY-MM-DD>.zip`, with `name` made safe for a file name. */
export function exportArchiveFilename(name: string): string {
  return `${sanitizePathSegment(name)}-${new Date().toISOString().split('T')[0]}.zip`
}

function toExportPayload(row: WorkflowRow, state: WorkflowExportState): WorkflowExportPayload {
  return {
    version: '1.0',
    exportedAt: new Date().toISOString(),
    workflow: {
      id: row.id,
      name: row.name,
      description: row.description,
      workspaceId: row.workspaceId,
      folderId: row.folderId,
    },
    state,
  }
}

export const exportAdminWorkflow = defineAdminUseCase(
  adminWorkflowOperations.export,
  async ({ input, audit }: AdminUseCaseArgs<{ workflowId: string }>) => {
    const [row] = await db.select().from(workflow).where(eq(workflow.id, input.workflowId)).limit(1)
    if (!row) throw new OrchestrationError('not_found', 'Workflow not found')

    const state = await loadWorkflowExportState(row)
    if (!state) throw new OrchestrationError('not_found', 'Workflow state not found')

    audit({
      workspaceId: row.workspaceId,
      action: AuditAction.WORKFLOW_EXPORTED,
      resourceType: AuditResourceType.WORKFLOW,
      resourceId: row.id,
      resourceName: row.name,
      description: `Admin API exported workflow "${row.name}"`,
      metadata: { format: 'json' },
    })
    return { data: toExportPayload(row, state) }
  },
  {
    /** A workflow with no workspace has no state to load, so the export answers 404 for it too. */
    async authorize({ input }) {
      const [row] = await db
        .select({ workspaceId: workflow.workspaceId })
        .from(workflow)
        .where(eq(workflow.id, input.workflowId))
        .limit(1)
      if (!row?.workspaceId) throw new OrchestrationError('not_found', 'Workflow not found')
    },
  }
)

type AdminWorkflowsExport =
  | { format: 'json'; workflows: WorkflowExportPayload[] }
  | { format: 'zip'; archive: ArrayBuffer; filename: string }

export const exportAdminWorkflows = defineAdminUseCase(
  adminWorkflowOperations.exportMany,
  async ({
    input,
    audit,
  }: AdminUseCaseArgs<{
    ids: string[]
    format: 'zip' | 'json'
  }>): Promise<AdminWorkflowsExport> => {
    const { ids, format } = input
    const rows = await db.select().from(workflow).where(inArray(workflow.id, ids))
    if (rows.length === 0) {
      throw new OrchestrationError('validation', 'No workflows found with the provided IDs')
    }

    const workflowExports = (await loadWorkflowExports(rows)).map(({ row, state }) =>
      toExportPayload(row, state)
    )

    let result: AdminWorkflowsExport
    if (format === 'json') {
      result = { format, workflows: workflowExports }
    } else {
      const zip = new JSZip()
      const seenFilenames = new Set<string>()

      for (const exportPayload of workflowExports) {
        const baseName = sanitizePathSegment(exportPayload.workflow.name)
        let filename = `${baseName}.json`
        let counter = 1

        while (seenFilenames.has(filename.toLowerCase())) {
          filename = `${baseName}-${counter}.json`
          counter++
        }
        seenFilenames.add(filename.toLowerCase())
        zip.file(filename, JSON.stringify(exportPayload, null, 2))
      }
      result = {
        format,
        archive: await (await zip.generateAsync({ type: 'blob' })).arrayBuffer(),
        filename: exportArchiveFilename('workflows-export'),
      }
    }

    /** One entry per source workspace, so each organization sees only its own workflows. */
    const idsByWorkspace = new Map<string | null, string[]>()
    for (const { workflow: exported } of workflowExports) {
      const exportedIds = idsByWorkspace.get(exported.workspaceId)
      if (exportedIds) exportedIds.push(exported.id)
      else idsByWorkspace.set(exported.workspaceId, [exported.id])
    }
    audit(
      ...Array.from(idsByWorkspace, ([workspaceId, workflowIds]) => ({
        workspaceId,
        action: AuditAction.WORKFLOW_EXPORTED,
        resourceType: AuditResourceType.WORKFLOW,
        description: `Admin API exported ${workflowIds.length} workflow(s)`,
        metadata: { format, exportedCount: workflowIds.length, workflowIds },
      }))
    )
    return result
  }
)
