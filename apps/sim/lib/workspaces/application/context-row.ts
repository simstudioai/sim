import { workspace } from '@sim/db/schema'
import type { ActiveWorkspaceApplicationContext } from '@/lib/workspaces/application/context'

/** The `workspace` columns behind {@link ActiveWorkspaceApplicationContext}. */
export const WORKSPACE_APPLICATION_CONTEXT_COLUMNS = {
  id: workspace.id,
  organizationId: workspace.organizationId,
  allowPersonalApiKeys: workspace.allowPersonalApiKeys,
  billedAccountUserId: workspace.billedAccountUserId,
}

/** Maps a row of {@link WORKSPACE_APPLICATION_CONTEXT_COLUMNS} to the application context. */
export function toWorkspaceApplicationContext(
  row: Pick<
    typeof workspace.$inferSelect,
    'id' | 'organizationId' | 'allowPersonalApiKeys' | 'billedAccountUserId'
  >
): ActiveWorkspaceApplicationContext {
  return {
    workspaceId: row.id,
    workspaceOrganizationId: row.organizationId,
    allowPersonalApiKeys: row.allowPersonalApiKeys,
    billedAccountUserId: row.billedAccountUserId,
  }
}
