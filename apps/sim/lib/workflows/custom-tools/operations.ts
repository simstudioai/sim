import { db } from '@sim/db'
import { customTools } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { generateShortId } from '@sim/utils/id'
import { and, desc, eq, inArray, isNull, or } from 'drizzle-orm'
import {
  type CursorKey,
  keysetColumns,
  type KeysetKey,
  keysetPage,
  listOrderBy,
  type ListSortOrder,
  resumeKeyset,
  searchFilter,
  textKey,
  timestampKey,
} from '@/lib/api/list-query'
import { generateRequestId } from '@/lib/core/utils/request'
import { assertValidCustomToolDeclaration } from '@/lib/custom-tools/schema'
import type { DbTransaction } from '@/lib/db/types'

const logger = createLogger('CustomToolsOperations')

export type CustomToolSortBy = 'title' | 'createdAt' | 'updatedAt'

/** A strict batch write found a title the workspace already holds; the caller's to fix. */
class CustomToolTitleConflictError extends Error {
  constructor(title: string) {
    super(`A tool with the title "${title}" already exists in this workspace`)
    this.name = 'CustomToolTitleConflictError'
  }
}

interface CustomToolWriteParams {
  tools: Array<{
    id?: string
    title: string
    schema: any
    code: string
  }>
  workspaceId: string
  userId: string
  requestId?: string
}

/**
 * What a batch write does with a tool it would insert under a title the
 * workspace already holds: `'error'` throws and rolls back the whole batch,
 * `'skip'` leaves the existing row untouched and writes the rest.
 */
type CustomToolTitleConflictPolicy = 'error' | 'skip'

/**
 * Ahead of the transaction so a batch is rejected whole rather than landing
 * the tools that preceded the unstorable one.
 */
function assertStorableBatch(tools: CustomToolWriteParams['tools']) {
  for (const tool of tools) {
    assertValidCustomToolDeclaration(tool.schema)
  }
}

/**
 * Writes the batch inside `tx`, returning the titles skipped under the `'skip'` policy.
 *
 * permission-group-enforced: custom_tools.use — by the custom tool operations, and by
 * `isCustomToolLibraryWithheld` for graph writes
 */
async function writeCustomTools(
  tx: DbTransaction,
  params: CustomToolWriteParams,
  onTitleConflict: CustomToolTitleConflictPolicy
): Promise<string[]> {
  const { tools, workspaceId, userId, requestId = generateRequestId() } = params
  const skippedTitles: string[] = []

  for (const tool of tools) {
    const nowTime = new Date()

    if (tool.id) {
      const existingWorkspaceTool = await tx
        .select()
        .from(customTools)
        .where(and(eq(customTools.id, tool.id), eq(customTools.workspaceId, workspaceId)))
        .limit(1)

      if (existingWorkspaceTool.length > 0) {
        await tx
          .update(customTools)
          .set({
            title: tool.title,
            schema: tool.schema,
            code: tool.code,
            updatedAt: nowTime,
          })
          .where(and(eq(customTools.id, tool.id), eq(customTools.workspaceId, workspaceId)))
        continue
      }

      const existingLegacyTool = await tx
        .select()
        .from(customTools)
        .where(
          and(
            eq(customTools.id, tool.id),
            isNull(customTools.workspaceId),
            eq(customTools.userId, userId)
          )
        )
        .limit(1)

      if (existingLegacyTool.length > 0) {
        await tx
          .update(customTools)
          .set({
            title: tool.title,
            schema: tool.schema,
            code: tool.code,
            updatedAt: nowTime,
          })
          .where(eq(customTools.id, tool.id))

        logger.info(`Updated legacy tool ${tool.id}`, { requestId })
        continue
      }
    }

    const row = {
      id: generateShortId(),
      workspaceId,
      userId,
      title: tool.title,
      schema: tool.schema,
      code: tool.code,
      createdAt: nowTime,
      updatedAt: nowTime,
    }

    if (onTitleConflict === 'skip') {
      /** A conflict-target insert, so a title a concurrent save just committed is skipped too. */
      const inserted = await tx
        .insert(customTools)
        .values(row)
        .onConflictDoNothing({ target: [customTools.workspaceId, customTools.title] })
        .returning({ id: customTools.id })
      if (inserted.length === 0) {
        logger.info(`Skipped custom tool "${tool.title}": title already exists`, { requestId })
        skippedTitles.push(tool.title)
      }
      continue
    }

    const duplicateTitle = await tx
      .select()
      .from(customTools)
      .where(and(eq(customTools.workspaceId, workspaceId), eq(customTools.title, tool.title)))
      .limit(1)

    if (duplicateTitle.length > 0) {
      throw new CustomToolTitleConflictError(tool.title)
    }

    await tx.insert(customTools).values(row)
  }

  return skippedTitles
}

/**
 * Internal function to create/update custom tools
 * Can be called from API routes or internal services
 */
export async function upsertCustomTools(params: CustomToolWriteParams) {
  assertStorableBatch(params.tools)

  return await db.transaction(async (tx) => {
    await writeCustomTools(tx, params, 'error')

    const resultTools = await tx
      .select()
      .from(customTools)
      .where(eq(customTools.workspaceId, params.workspaceId))
      .orderBy(desc(customTools.createdAt))

    return resultTools
  })
}

/**
 * `upsertCustomTools` for writes that re-offer tools they may already have
 * stored (workflow saves and imports): a tool whose title the workspace already
 * holds is skipped, leaving that row untouched, instead of failing the batch.
 *
 * @returns The titles that were skipped.
 */
export async function upsertCustomToolsSkippingTakenTitles(
  params: CustomToolWriteParams
): Promise<{ skippedTitles: string[] }> {
  assertStorableBatch(params.tools)

  const skippedTitles = await db.transaction((tx) => writeCustomTools(tx, params, 'skip'))
  return { skippedTitles }
}

export async function listCustomTools(params: { userId: string; workspaceId?: string }) {
  const { userId, workspaceId } = params
  return workspaceId
    ? db
        .select()
        .from(customTools)
        .where(
          or(
            eq(customTools.workspaceId, workspaceId),
            and(isNull(customTools.workspaceId), eq(customTools.userId, userId))
          )
        )
        .orderBy(desc(customTools.createdAt))
    : db
        .select()
        .from(customTools)
        .where(and(isNull(customTools.workspaceId), eq(customTools.userId, userId)))
        .orderBy(desc(customTools.createdAt))
}

type CustomToolRow = typeof customTools.$inferSelect

const customToolId = textKey<CustomToolRow>(customTools.id, (row) => row.id)

/**
 * Keyset orderings for the public list's sortable fields, made total over the
 * contract enum by `satisfies`. Each ends in `id` so tools sharing a title or a
 * timestamp still come back in a stable order — which is also what makes the
 * cursor resumable, since a non-unique final key can repeat or skip a row at a
 * page boundary.
 */
const CUSTOM_TOOL_SORTS = {
  title: [textKey<CustomToolRow>(customTools.title, (row) => row.title), customToolId],
  createdAt: [
    timestampKey<CustomToolRow>(customTools.createdAt, (row) => row.createdAt),
    customToolId,
  ],
  updatedAt: [
    timestampKey<CustomToolRow>(customTools.updatedAt, (row) => row.updatedAt),
    customToolId,
  ],
} satisfies Record<CustomToolSortBy, readonly KeysetKey<CustomToolRow>[]>

/**
 * Workspace-scoped reads and deletes.
 *
 * The functions above tolerate legacy personal tools (`workspace_id IS NULL`,
 * owned by one user) alongside workspace ones. The public API is workspace-
 * scoped in every direction, so it uses these instead — a caller holding a
 * workspace key must never reach another user's personal tool.
 */
export async function listWorkspaceCustomTools(params: {
  workspaceId: string
  /** Case-insensitive substring match on the tool title. */
  search?: string
  sortBy?: CustomToolSortBy
  sortOrder?: ListSortOrder
  limit: number
  cursorKeys?: CursorKey[]
}) {
  const { sortBy = 'createdAt', sortOrder = 'desc', limit } = params
  const keys = CUSTOM_TOOL_SORTS[sortBy]
  const resumeAfter = resumeKeyset(keys, params.cursorKeys, sortOrder)

  const rows = await db
    .select()
    .from(customTools)
    .where(
      and(
        eq(customTools.workspaceId, params.workspaceId),
        searchFilter(customTools.title, params.search),
        resumeAfter
      )
    )
    .orderBy(...listOrderBy(keysetColumns(keys), sortOrder))
    .limit(limit + 1)

  return keysetPage(keys, rows, limit)
}

export async function getWorkspaceCustomTool(params: { workspaceId: string; toolId: string }) {
  const [row] = await db
    .select()
    .from(customTools)
    .where(and(eq(customTools.id, params.toolId), eq(customTools.workspaceId, params.workspaceId)))
    .limit(1)
  return row ?? null
}

/** Titles are unique per workspace (`custom_tools_workspace_title_unique`). */
export async function getWorkspaceCustomToolByTitle(params: {
  workspaceId: string
  title: string
}) {
  const [row] = await db
    .select()
    .from(customTools)
    .where(
      and(eq(customTools.workspaceId, params.workspaceId), eq(customTools.title, params.title))
    )
    .limit(1)
  return row ?? null
}

/**
 * Updates a workspace tool in place, returning the updated row or null when the
 * id no longer resolves in that workspace.
 *
 * Deliberately not `upsertCustomTools`: that treats an unresolvable id as a
 * create and inserts under a *new* id, so a tool deleted concurrently with an
 * edit would be silently re-created as an orphan under a different id while the
 * caller's follow-up read of the original id 404s.
 */
export async function updateWorkspaceCustomTool(params: {
  workspaceId: string
  toolId: string
  title: string
  schema: unknown
  code: string
}) {
  const [row] = await db
    .update(customTools)
    .set({
      title: params.title,
      schema: params.schema,
      code: params.code,
      updatedAt: new Date(),
    })
    .where(and(eq(customTools.id, params.toolId), eq(customTools.workspaceId, params.workspaceId)))
    .returning()
  return row ?? null
}

export async function deleteWorkspaceCustomTool(params: {
  workspaceId: string
  toolId: string
}): Promise<boolean> {
  const deleted = await db
    .delete(customTools)
    .where(and(eq(customTools.id, params.toolId), eq(customTools.workspaceId, params.workspaceId)))
    .returning({ id: customTools.id })
  return deleted.length > 0
}

/**
 * {@link deleteWorkspaceCustomTool} that also reaches the user's own legacy
 * personal tool, the counterpart of {@link getAvailableCustomTool}'s fallback.
 */
export async function deleteAvailableCustomTool(params: {
  workspaceId: string
  userId: string
  toolId: string
}): Promise<boolean> {
  const deleted = await db
    .delete(customTools)
    .where(
      and(
        eq(customTools.id, params.toolId),
        or(
          eq(customTools.workspaceId, params.workspaceId),
          and(isNull(customTools.workspaceId), eq(customTools.userId, params.userId))
        )
      )
    )
    .returning({ id: customTools.id })
  return deleted.length > 0
}

export type AvailableCustomToolLookup = 'id' | 'id_or_title'

export async function getAvailableCustomTool(params: {
  identifier: string
  userId?: string
  workspaceId: string
  lookup: AvailableCustomToolLookup
}) {
  const identifierCondition =
    params.lookup === 'id'
      ? eq(customTools.id, params.identifier)
      : or(eq(customTools.id, params.identifier), eq(customTools.title, params.identifier))

  const workspaceTool = await db
    .select()
    .from(customTools)
    .where(and(eq(customTools.workspaceId, params.workspaceId), identifierCondition))
    .limit(1)
  if (workspaceTool[0]) return workspaceTool[0]
  if (!params.userId) return null

  const legacyTool = await db
    .select()
    .from(customTools)
    .where(
      and(
        isNull(customTools.workspaceId),
        eq(customTools.userId, params.userId),
        identifierCondition
      )
    )
    .limit(1)
  return legacyTool[0] || null
}

/**
 * {@link getAvailableCustomTool} with `lookup: 'id'` for many ids, in at most two statements: each
 * id's workspace tool, else the user's legacy tool with that id. Ids that match neither are absent.
 */
export async function getAvailableCustomToolsByIds(params: {
  ids: readonly string[]
  userId?: string
  workspaceId: string
}) {
  const ids = [...new Set(params.ids)]
  if (ids.length === 0) return []
  const workspaceTools = await db
    .select()
    .from(customTools)
    .where(and(eq(customTools.workspaceId, params.workspaceId), inArray(customTools.id, ids)))
  const found = new Set(workspaceTools.map((tool) => tool.id))
  const missing = ids.filter((id) => !found.has(id))
  if (missing.length === 0 || !params.userId) return workspaceTools

  const legacyTools = await db
    .select()
    .from(customTools)
    .where(
      and(
        isNull(customTools.workspaceId),
        eq(customTools.userId, params.userId),
        inArray(customTools.id, missing)
      )
    )
  return [...workspaceTools, ...legacyTools]
}

export async function getCustomToolById(params: {
  toolId: string
  userId: string
  workspaceId?: string
}) {
  if (!params.workspaceId) {
    const [legacyTool] = await db
      .select()
      .from(customTools)
      .where(
        and(
          eq(customTools.id, params.toolId),
          isNull(customTools.workspaceId),
          eq(customTools.userId, params.userId)
        )
      )
      .limit(1)
    return legacyTool ?? null
  }

  return getAvailableCustomTool({
    identifier: params.toolId,
    userId: params.userId,
    workspaceId: params.workspaceId,
    lookup: 'id',
  })
}
