import { retiredWorkspaceItemOutcome, workspace } from '@sim/db/schema'
import { eq, sql } from 'drizzle-orm'
import {
  RETIRED_WORKSPACE_REPORT_KINDS,
  type RetiredWorkspaceReportKind,
} from '@/lib/api/contracts/v2/retired-workspaces'
import type { DbTransaction } from '@/lib/db/types'
import { emitOrganizationWebhookEventTx } from '@/lib/organization-webhooks/emit'
import { liveItems } from '@/lib/workspaces/retirement/items'

/** Who archived a workspace: a person, or Sim itself (the daily sweep, a ban). */
export type WorkspaceArchiveActor = { kind: 'user'; id: string } | { kind: 'system' }

/**
 * Records every live item of a retired workspace as deleted and announces it, in the transaction
 * that archives the workspace and before its items are archived. An item that already has an
 * outcome for this retirement keeps it. Does nothing for a workspace that is not retired or is
 * already archived.
 *
 * One `INSERT … SELECT` per kind over the rows the archive is about to update. There is no row
 * limit: one would lose the record of the items past it.
 */
export async function recordRetiredWorkspaceDeletionTx(
  tx: DbTransaction,
  workspaceId: string,
  actor: WorkspaceArchiveActor
): Promise<void> {
  const [source] = await tx
    .select({
      organizationId: workspace.organizationId,
      retiredAt: workspace.retiredAt,
      archivedAt: workspace.archivedAt,
    })
    .from(workspace)
    .where(eq(workspace.id, workspaceId))
    .limit(1)
  if (!source?.organizationId || !source.retiredAt || source.archivedAt) return
  const { organizationId } = source

  const counts: Record<RetiredWorkspaceReportKind, number> = {
    workflow: 0,
    schedule: 0,
    deployment: 0,
    knowledge_base: 0,
    table: 0,
    file: 0,
  }
  for (const kind of RETIRED_WORKSPACE_REPORT_KINDS) {
    const [recorded] = await tx.execute<{ n: number }>(sql`
      WITH recorded AS (
        INSERT INTO ${retiredWorkspaceItemOutcome} (id, organization_id, source_workspace_id,
          retired_at, item_kind, item_id, parent_item_id, item_name, item_created_at,
          item_last_used_at, item_usage, details, outcome, actor_kind, actor_id)
        SELECT gen_random_uuid()::text, source.organization_id, source.id, source.retired_at,
          ${kind}::text, live.id, live.parent_item_id, live.name, live.created_at,
          live.last_used_at, live.usage, live.details, 'deleted', ${actor.kind}::text,
          ${actor.kind === 'user' ? actor.id : null}::text
        FROM ${workspace} AS source CROSS JOIN ${liveItems(kind, workspaceId)} AS live
        WHERE source.id = ${workspaceId}
        ON CONFLICT (source_workspace_id, retired_at, item_kind, item_id) DO NOTHING
        RETURNING 1
      )
      SELECT count(*)::int AS n FROM recorded`)
    counts[kind] = recorded.n
  }

  await emitOrganizationWebhookEventTx(tx, {
    organizationId,
    type: 'workspace.retired_items.deleted',
    data: { workspaceId, counts },
  })
}
