import { folder as folderTable } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import {
  assertFolderMutableInTree,
  buildFolderLockTree,
  FolderLockedError,
} from '@sim/platform-authz/workflow'
import { getPostgresErrorCode } from '@sim/utils/errors'
import { and, eq, inArray, isNull, sql } from 'drizzle-orm'
import { type NextRequest, NextResponse } from 'next/server'
import { reorderFoldersContract } from '@/lib/api/contracts'
import { parseRequest } from '@/lib/api/server'
import { getSession } from '@/lib/auth'
import { withRouteHandler } from '@/lib/core/utils/with-route-handler'
import { withTransactionRetry } from '@/lib/db/transaction'
import { acquireFolderMutationLock } from '@/lib/folders/locks'
import { type FolderMove, recordFolderMoves } from '@/lib/folders/move-audit'
import { folderResourceSupportsLocking } from '@/lib/folders/resource-traits'
import { getUserEntityPermissions } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('FolderReorderAPI')

export const PUT = withRouteHandler(async (req: NextRequest) => {
  const session = await getSession()

  if (!session?.user?.id) {
    logger.warn('Unauthorized folder reorder attempt')
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  try {
    const parsed = await parseRequest(reorderFoldersContract, req, {})
    if (!parsed.success) return parsed.response
    const { workspaceId, resourceType, updates } = parsed.data.body

    const permission = await getUserEntityPermissions(session.user.id, 'workspace', workspaceId)
    if (!permission || permission === 'read') {
      logger.warn(`User ${session.user.id} lacks write permission for workspace ${workspaceId}`)
      return NextResponse.json({ error: 'Write access required' }, { status: 403 })
    }

    let moves: FolderMove[] = []
    const response = await withTransactionRetry(
      async (tx) => {
        moves = []
        await acquireFolderMutationLock(tx, workspaceId, resourceType)
        const folderIds = updates.map((u) => u.id)
        /**
         * Archived folders are excluded here for the same reason `PUT /api/folders/[id]`
         * excludes them: lock resolution skips archived rows, so an archived-but-locked
         * folder would otherwise become mutable while its cascade is still recoverable.
         */
        const existingFolders = await tx
          .select({ id: folderTable.id, workspaceId: folderTable.workspaceId })
          .from(folderTable)
          .where(
            and(
              inArray(folderTable.id, folderIds),
              eq(folderTable.resourceType, resourceType),
              isNull(folderTable.deletedAt)
            )
          )

        const validIds = new Set(
          existingFolders.filter((f) => f.workspaceId === workspaceId).map((f) => f.id)
        )
        const validUpdates = updates.filter((u) => validIds.has(u.id))

        if (validUpdates.length === 0) {
          return NextResponse.json({ error: 'No valid folders to update' }, { status: 400 })
        }

        const targetParentIds = Array.from(
          new Set(validUpdates.map((u) => u.parentId).filter((id): id is string => Boolean(id)))
        )

        if (targetParentIds.length > 0) {
          const parentFolders = await tx
            .select({
              id: folderTable.id,
              workspaceId: folderTable.workspaceId,
              archivedAt: folderTable.deletedAt,
            })
            .from(folderTable)
            .where(
              and(
                inArray(folderTable.id, targetParentIds),
                eq(folderTable.resourceType, resourceType)
              )
            )

          const validParentIds = new Set(
            parentFolders
              .filter((f) => f.workspaceId === workspaceId && !f.archivedAt)
              .map((f) => f.id)
          )

          for (const update of validUpdates) {
            if (!update.parentId) continue
            if (update.parentId === update.id) {
              return NextResponse.json(
                { error: 'Folder cannot be its own parent' },
                { status: 400 }
              )
            }
            if (!validParentIds.has(update.parentId)) {
              return NextResponse.json({ error: 'Parent folder not found' }, { status: 400 })
            }
          }
        }

        const workspaceFolders = await tx
          .select({
            id: folderTable.id,
            name: folderTable.name,
            parentId: folderTable.parentId,
            locked: folderTable.locked,
            deletedAt: folderTable.deletedAt,
          })
          .from(folderTable)
          .where(
            and(
              eq(folderTable.workspaceId, workspaceId),
              eq(folderTable.resourceType, resourceType)
            )
          )

        const parentById = new Map<string, string | null>()
        for (const folder of workspaceFolders) {
          parentById.set(folder.id, folder.parentId)
        }
        for (const update of validUpdates) {
          if (update.parentId !== undefined) {
            parentById.set(update.id, update.parentId || null)
          }
        }

        for (const update of validUpdates) {
          const visited = new Set<string>()
          let cursor: string | null = update.id
          while (cursor) {
            if (visited.has(cursor)) {
              return NextResponse.json(
                { error: 'Cannot create circular folder reference' },
                { status: 400 }
              )
            }
            visited.add(cursor)
            cursor = parentById.get(cursor) ?? null
          }
        }

        if (folderResourceSupportsLocking(resourceType)) {
          // Locks resolve against the tree as stored, before this batch reparents anything.
          const lockTree = buildFolderLockTree(
            workspaceFolders.filter((folder) => !folder.deletedAt)
          )
          for (const update of validUpdates) {
            assertFolderMutableInTree(update.id, lockTree)
            if (update.parentId !== undefined) {
              assertFolderMutableInTree(update.parentId, lockTree)
            }
          }
        }

        // One row per folder, merged in request order: a repeated id keeps its last sort order and
        // its last given parent.
        const merged = new Map<string, { sortOrder: number; parentId: string | null | undefined }>()
        for (const update of validUpdates) {
          merged.set(update.id, {
            sortOrder: update.sortOrder,
            parentId:
              update.parentId !== undefined
                ? update.parentId || null
                : merged.get(update.id)?.parentId,
          })
        }
        const rows = JSON.stringify(
          Array.from(merged, ([id, update]) => ({
            id,
            sort_order: update.sortOrder,
            moves: update.parentId !== undefined,
            parent_id: update.parentId ?? null,
          }))
        )
        const now = new Date()
        // A savepoint around the single statement: it applies the batch in plan order, which can
        // hit the active-name unique index where request order would not (a folder leaving a
        // parent before a same-named one arrives). On that conflict, replay one update per folder in
        // request order.
        try {
          await tx.transaction((savepoint) =>
            savepoint.execute(sql`
              UPDATE ${folderTable}
              SET sort_order = target.sort_order,
                parent_id = CASE WHEN target.moves THEN target.parent_id ELSE ${folderTable.parentId} END,
                updated_at = ${sql.param(now, folderTable.updatedAt)}
              FROM jsonb_to_recordset(${rows}::jsonb)
                AS target(id text, sort_order integer, moves boolean, parent_id text)
              WHERE ${folderTable.id} = target.id
                AND ${folderTable.resourceType} = ${resourceType}
                AND ${folderTable.deletedAt} IS NULL
            `)
          )
        } catch (error) {
          if (getPostgresErrorCode(error) !== '23505') throw error
          for (const [id, update] of merged) {
            await tx
              .update(folderTable)
              .set({
                sortOrder: update.sortOrder,
                updatedAt: now,
                ...(update.parentId !== undefined ? { parentId: update.parentId } : {}),
              })
              .where(
                and(
                  eq(folderTable.id, id),
                  eq(folderTable.resourceType, resourceType),
                  isNull(folderTable.deletedAt)
                )
              )
          }
        }

        moves = workspaceFolders.flatMap(({ id, name, parentId: previousParentId }) => {
          const parentId = merged.get(id)?.parentId
          return parentId === undefined || parentId === previousParentId
            ? []
            : [{ id, name, previousParentId, parentId }]
        })

        logger.info(
          `Reordered ${validUpdates.length} ${resourceType} folders in workspace ${workspaceId}`
        )

        return NextResponse.json({ success: true, updated: validUpdates.length })
      },
      { label: 'reorder-folders' }
    )
    recordFolderMoves({ workspaceId, resourceType, actor: session.user, moves })
    return response
  } catch (error) {
    if (error instanceof FolderLockedError) {
      return NextResponse.json({ error: error.message }, { status: error.status })
    }

    // Reorder can reparent, which moves a folder into a new sibling set and brings it under
    // the partial unique index on active (workspaceId, resourceType, parent, name). The user
    // picked both the name and the destination here, so this is a conflict to surface, not a
    // name to silently deduplicate.
    if (getPostgresErrorCode(error) === '23505') {
      return NextResponse.json(
        { error: 'A folder with this name already exists in this location' },
        { status: 409 }
      )
    }

    logger.error('Error reordering folders', error)
    return NextResponse.json({ error: 'Failed to reorder folders' }, { status: 500 })
  }
})
