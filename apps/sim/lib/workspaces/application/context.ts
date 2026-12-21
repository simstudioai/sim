import { db } from '@sim/db'
import { workspace } from '@sim/db/schema'
import { and, eq, isNull } from 'drizzle-orm'
import type { WorkspaceAuthorizationContext } from '@/lib/core/application'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  toWorkspaceApplicationContext,
  WORKSPACE_APPLICATION_CONTEXT_COLUMNS,
} from '@/lib/workspaces/application/context-row'

export interface ActiveWorkspaceApplicationContext extends WorkspaceAuthorizationContext {
  billedAccountUserId: string
}

/** Loads canonical workspace state required by application authorization. */
export async function loadWorkspaceApplicationContext(
  workspaceId: string,
  options: { includeArchived?: boolean } = {}
): Promise<ActiveWorkspaceApplicationContext | null> {
  const [row] = await db
    .select(WORKSPACE_APPLICATION_CONTEXT_COLUMNS)
    .from(workspace)
    .where(
      and(
        eq(workspace.id, workspaceId),
        options.includeArchived ? undefined : isNull(workspace.archivedAt)
      )
    )
    .limit(1)

  return row ? toWorkspaceApplicationContext(row) : null
}

/** Loads active canonical workspace state required by application authorization. */
export async function loadActiveWorkspaceApplicationContext(
  workspaceId: string
): Promise<ActiveWorkspaceApplicationContext | null> {
  return loadWorkspaceApplicationContext(workspaceId)
}

/**
 * Active canonical workspace state, or a not-found for a workspace the caller
 * cannot be told apart from one that does not exist.
 */
export async function resolveActiveWorkspaceApplicationContext(
  workspaceId: string
): Promise<ActiveWorkspaceApplicationContext> {
  const context = await loadActiveWorkspaceApplicationContext(workspaceId)
  if (!context) throw new OrchestrationError('not_found', 'Workspace not found')
  return context
}
