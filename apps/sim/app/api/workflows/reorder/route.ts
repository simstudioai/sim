import { db } from '@sim/db'
import { workflow } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import {
  assertFolderMutableInTree,
  assertWorkflowMutableInTree,
  FolderLockedError,
  FolderNotFoundError,
  loadFolderLockTree,
  WorkflowLockedError,
} from '@sim/platform-authz/workflow'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { eq, inArray, sql } from 'drizzle-orm'
import { type NextRequest, NextResponse } from 'next/server'
import { reorderWorkflowsContract } from '@/lib/api/contracts/workflows'
import { parseRequest } from '@/lib/api/server'
import { checkSessionOrInternalAuth } from '@/lib/auth/hybrid'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { notifyWorkspaceWorkflowsChanged } from '@/lib/realtime/notify'
import { recordWorkflowMoves } from '@/lib/workflows/move-audit'
import { getUserEntityPermissions } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('WorkflowReorderAPI')

export const PUT = withRouteHandler(async (req: NextRequest) => {
  const auth = await checkSessionOrInternalAuth(req, { requireWorkflowId: false })
  if (!auth.success || !auth.userId) {
    logger.warn('Unauthorized reorder attempt')
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const userId = auth.userId

  try {
    const parsed = await parseRequest(reorderWorkflowsContract, req, {})
    if (!parsed.success) return parsed.response
    const { workspaceId, updates } = parsed.data.body

    const permission = await getUserEntityPermissions(userId, 'workspace', workspaceId)
    if (!permission || permission === 'read') {
      logger.warn(`User ${userId} lacks write permission for workspace ${workspaceId}`)
      return NextResponse.json({ error: 'Write access required' }, { status: 403 })
    }

    const workflowIds = updates.map((u) => u.id)
    const { workflowsById, validUpdates } = await db.transaction(async (tx) => {
      const existingWorkflows = await tx
        .select({
          id: workflow.id,
          name: workflow.name,
          workspaceId: workflow.workspaceId,
          locked: workflow.locked,
          folderId: workflow.folderId,
          archivedAt: workflow.archivedAt,
        })
        .from(workflow)
        .where(inArray(workflow.id, workflowIds))

      const workflowsById = new Map(
        existingWorkflows.filter((w) => w.workspaceId === workspaceId).map((w) => [w.id, w])
      )
      const validUpdates = updates.filter((u) => workflowsById.has(u.id))
      if (validUpdates.length === 0) return { workflowsById, validUpdates }

      const folders = await loadFolderLockTree(workspaceId, tx)
      for (const update of validUpdates) {
        const current = workflowsById.get(update.id)
        if (current) assertWorkflowMutableInTree(current, folders)
        if (update.folderId !== undefined) {
          if (update.folderId && !folders.has(update.folderId)) throw new FolderNotFoundError()
          assertFolderMutableInTree(update.folderId, folders)
        }
      }

      // One row per workflow, merged in request order: a repeated id keeps its last sort order and
      // its last given folder.
      const merged = new Map<string, { sortOrder: number; folderId: string | null | undefined }>()
      for (const update of validUpdates) {
        merged.set(update.id, {
          sortOrder: update.sortOrder,
          folderId:
            update.folderId !== undefined ? update.folderId : merged.get(update.id)?.folderId,
        })
      }
      const rows = JSON.stringify(
        Array.from(merged, ([id, update]) => ({
          id,
          sort_order: update.sortOrder,
          moves: update.folderId !== undefined,
          folder_id: update.folderId ?? null,
        }))
      )
      const now = new Date()
      // A savepoint around the single statement: it applies the batch in plan order, which can
      // hit the active-name unique index where request order would not (a workflow leaving a
      // folder before a same-named one arrives). On that conflict, replay one update per workflow in
      // request order.
      try {
        await tx.transaction((savepoint) =>
          savepoint.execute(sql`
            UPDATE ${workflow}
            SET sort_order = target.sort_order,
              folder_id = CASE WHEN target.moves THEN target.folder_id ELSE ${workflow.folderId} END,
              updated_at = ${sql.param(now, workflow.updatedAt)}
            FROM jsonb_to_recordset(${rows}::jsonb)
              AS target(id text, sort_order integer, moves boolean, folder_id text)
            WHERE ${workflow.id} = target.id
          `)
        )
      } catch (error) {
        if (getPostgresErrorCode(error) !== '23505') throw error
        for (const [id, update] of merged) {
          await tx
            .update(workflow)
            .set({
              sortOrder: update.sortOrder,
              updatedAt: now,
              ...(update.folderId !== undefined ? { folderId: update.folderId } : {}),
            })
            .where(eq(workflow.id, id))
        }
      }
      return { workflowsById, validUpdates }
    })

    if (validUpdates.length === 0) {
      return NextResponse.json({ error: 'No valid workflows to update' }, { status: 400 })
    }

    recordWorkflowMoves({
      workspaceId,
      actorId: userId,
      workflows: workflowsById,
      updates: validUpdates,
    })
    logger.info(`Reordered ${validUpdates.length} workflows in workspace ${workspaceId}`)

    await notifyWorkspaceWorkflowsChanged(workspaceId)

    return NextResponse.json({ success: true, updated: validUpdates.length })
  } catch (error) {
    if (
      error instanceof WorkflowLockedError ||
      error instanceof FolderLockedError ||
      error instanceof FolderNotFoundError
    ) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }

    // Moving a workflow into a folder that already holds an active workflow with its name hits
    // the active-name unique index even in request order: a conflict the user can fix.
    if (getPostgresErrorCode(error) === '23505') {
      return NextResponse.json(
        { error: 'A workflow with this name already exists in this folder' },
        { status: 409 }
      )
    }

    logger.error('Error reordering workflows', error)
    return NextResponse.json({ error: 'Failed to reorder workflows' }, { status: 500 })
  }
})
