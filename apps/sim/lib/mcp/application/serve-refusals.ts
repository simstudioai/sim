import { AuditAction, AuditResourceType, recordAccessDenied, servedRequest } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { recordOperationRefusal } from '@/lib/core/application/refusal-audit'
import { mcpServerOperations } from '@/lib/mcp/application/operations'

const operation = mcpServerOperations.serveWorkflowDeployment

/** A published server, as far as recording a caller it refused needs. */
interface ServedMcpServer {
  id: string
  name: string
  workspaceId: string
  workspaceOrganizationId: string | null
}

/** Records a caller the server's workspace refused, as an operation's own funnel would. */
export function recordServeRefusal(
  server: ServedMcpServer,
  principal: Principal,
  error: unknown
): void {
  recordOperationRefusal({
    error,
    principal,
    operation,
    target: { workspaceId: server.workspaceId, organizationId: server.workspaceOrganizationId },
  })
}

/**
 * Records a caller refused before anything showed that the server's workspace may be told who they
 * are, so the entry belongs to the caller's own organization.
 */
export function recordUnplacedServeRefusal(principal: Principal, error: unknown): void {
  recordOperationRefusal({ error, principal, operation })
}

/** Records a caller of a public server, who presents no credential, by address alone. */
export function recordPublicServeRefusal(server: ServedMcpServer): void {
  /** A workspace outside any organization has no audit log to show the entry in. */
  if (server.workspaceOrganizationId === null) return
  recordAccessDenied({
    key: JSON.stringify([operation.id, server.id]),
    params: {
      workspaceId: server.workspaceId,
      actorId: null,
      action: AuditAction.ACCESS_DENIED,
      resourceType: AuditResourceType.MCP_SERVER,
      resourceId: server.id,
      resourceName: server.name,
      description: `Refused ${operation.id} to a public caller`,
      metadata: { operation: operation.id, reason: 'PUBLIC_ACCESS_DISABLED' },
      request: servedRequest(),
    },
  })
}
