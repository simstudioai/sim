import { toRecord } from '@sim/utils/object'
import type { WorkflowMcpServer, WorkflowMcpTool } from '@/lib/api/contracts/workflow-mcp-servers'
import type { WorkflowMcpServerRow, WorkflowMcpToolRow } from '@/lib/mcp/queries'

/** A stored server row on the editor's wire, timestamps as ISO strings. */
export function toWorkflowMcpServerResponse(row: WorkflowMcpServerRow): WorkflowMcpServer {
  return {
    ...row,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}

/** A stored tool row on the editor's wire, timestamps as ISO strings. */
export function toWorkflowMcpToolResponse(row: WorkflowMcpToolRow): WorkflowMcpTool {
  return {
    ...row,
    parameterSchema: toRecord(row.parameterSchema),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  }
}
