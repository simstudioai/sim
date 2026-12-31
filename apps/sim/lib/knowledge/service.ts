import { db } from '@sim/db'
import { document, documentReview, knowledgeBase, knowledgeConnector } from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { getPostgresConstraintName, getPostgresErrorCode } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { filterUndefined } from '@sim/utils/object'
import type { SQL } from 'drizzle-orm'
import {
  and,
  count,
  eq,
  inArray,
  isNotNull,
  isNull,
  ne,
  not,
  notExists,
  or,
  sql,
} from 'drizzle-orm'
import type { V2KnowledgeBaseSortBy } from '@/lib/api/contracts/v2/knowledge'
import type { CursorKey, KeysetKey, ListSortOrder } from '@/lib/api/list-query'
import {
  keysetColumns,
  keysetPage,
  listOrderBy,
  resumeKeyset,
  searchFilter,
  textKey,
  timestampKey,
} from '@/lib/api/list-query'
import {
  applyStorageUsageDeltasInTx,
  maybeNotifyStorageLimitForBillingContext,
  resolveStorageBillingContext,
  type StorageBillingContext,
} from '@/lib/billing/storage'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import {
  type ResourceOwner,
  resourceScopeColumns,
  resourceScopeFromOwner,
} from '@/lib/core/resource-scope'
import { resourceScopeCondition } from '@/lib/core/resource-scope.server'
import { generateRestoreName } from '@/lib/core/utils/restore-name'
import { textArrayLiteral } from '@/lib/db/arrays'
import { findActiveFolder, resolveRestoredFolderId } from '@/lib/folders/queries'
import { isKnowledgeMemberAccessAvailable } from '@/lib/knowledge/access/availability'
import {
  documentAccessFollowsConnector,
  knowledgeAccessCondition,
} from '@/lib/knowledge/access/predicate'
import type { KnowledgeAccessProvider } from '@/lib/knowledge/access/types'
import {
  ACTIVE_KNOWLEDGE_BASE_REFERENCE_FIELDS,
  type ActiveKnowledgeBaseReference,
  toActiveKnowledgeBaseReference,
} from '@/lib/knowledge/active-base-reference'
import { mirrorsSourceAcls } from '@/lib/knowledge/connectors/access-modes'
import { ACTIVE_DOCUMENT_CONDITIONS } from '@/lib/knowledge/documents/active'
import { type KnowledgeReadAccess, knowledgeReadAccessBatches } from '@/lib/knowledge/read-access'
import {
  findKnowledgeBasesWithWorkInFlightInTx,
  readKnowledgeBaseStorageBytesInTx,
  rebindKnowledgeBaseFilesInTx,
} from '@/lib/knowledge/rehome'
import { lockOrganizationSearchApproval } from '@/lib/knowledge/search/integration-policy'
import type {
  ChunkingConfig,
  CreateKnowledgeBaseData,
  KnowledgeBaseSummary,
  KnowledgeBaseWithCounts,
} from '@/lib/knowledge/types'
import { getUserEntityPermissions } from '@/lib/workspaces/permissions/utils'

const logger = createLogger('KnowledgeBaseService')

/**
 * Every caller-fixable knowledge-base failure is an {@link OrchestrationError},
 * so `lib/knowledge/orchestration` classifies it by class and each surface maps
 * that one class to its own status. Message text is then free to change without
 * silently moving a 409 to a 400.
 */
export class KnowledgeBaseConflictError extends OrchestrationError {
  constructor(name: string) {
    super(
      'conflict',
      `A knowledge base named "${name}" already exists in this workspace. Names are unique across the whole workspace — folders do not namespace them — so pick a different name, or rename/delete the existing knowledge base first.`
    )
    this.name = 'KnowledgeBaseConflictError'
  }
}

export class KnowledgeBasePermissionError extends OrchestrationError {
  constructor(message: string) {
    super('forbidden', message)
    this.name = 'KnowledgeBasePermissionError'
  }
}

/** Raised when a caller files a knowledge base under a folder it may not use. */
export class KnowledgeBaseFolderError extends OrchestrationError {
  constructor() {
    super('validation', 'Folder not found in this workspace')
    this.name = 'KnowledgeBaseFolderError'
  }
}

/** Raised when a knowledge base the caller named does not exist (or is archived). */
class KnowledgeBaseNotFoundError extends OrchestrationError {
  constructor(knowledgeBaseId: string) {
    super('not_found', `Knowledge base ${knowledgeBaseId} not found`)
    this.name = 'KnowledgeBaseNotFoundError'
  }
}

/** Raised when a knowledge base would change workspace while work billed to its current one runs. */
class KnowledgeBaseBusyError extends OrchestrationError {
  constructor() {
    super(
      'conflict',
      'This knowledge base can’t move while its documents are being synced, imported or indexed. Try again once that finishes.'
    )
    this.name = 'KnowledgeBaseBusyError'
  }
}

/**
 * Verifies `folderId` is an active `knowledge_base` folder in `workspaceId`. A `null` target
 * (the workspace root) needs no check.
 */
async function assertKnowledgeBaseFolder(
  folderId: string | null | undefined,
  workspaceId: string | null
): Promise<void> {
  if (!folderId) return
  if (!workspaceId) throw new KnowledgeBaseFolderError()
  if (!(await findActiveFolder(folderId, workspaceId, 'knowledge_base'))) {
    throw new KnowledgeBaseFolderError()
  }
}

export type KnowledgeBaseScope = 'active' | 'archived' | 'all'

interface KnowledgeBaseStorageMove {
  sourceContext: StorageBillingContext
  sourceWorkspaceId: string
  destinationContext: StorageBillingContext
}

/** The columns a knowledge-base keyset orders and resumes on. */
interface KnowledgeBaseSortRow {
  id: string
  name: string
  createdAt: Date
  updatedAt: Date
}

const knowledgeBaseIdKey = textKey<KnowledgeBaseSortRow>(knowledgeBase.id, (row) => row.id)

/**
 * Keyset orderings for the public list's sortable fields, made total over the
 * contract enum by `satisfies`.
 *
 * Each ends in `id` rather than `createdAt`. `createdAt` is not unique, so it
 * could not separate two knowledge bases created in the same millisecond — which
 * left ties in an order the planner chose, and would let a cursor repeat or skip
 * a row at a page boundary now that the list pages.
 */
const KNOWLEDGE_BASE_SORTS = {
  name: [textKey<KnowledgeBaseSortRow>(knowledgeBase.name, (row) => row.name), knowledgeBaseIdKey],
  createdAt: [
    timestampKey<KnowledgeBaseSortRow>(knowledgeBase.createdAt, (row) => row.createdAt),
    knowledgeBaseIdKey,
  ],
  updatedAt: [
    timestampKey<KnowledgeBaseSortRow>(knowledgeBase.updatedAt, (row) => row.updatedAt),
    knowledgeBaseIdKey,
  ],
} satisfies Record<V2KnowledgeBaseSortBy, readonly KeysetKey<KnowledgeBaseSortRow>[]>

export interface GetKnowledgeBasesOptions {
  /** Totals each base's documents as this reader sees them. Omitted, no document is read. */
  countsFor?: KnowledgeReadAccess
  /** Restrict to one knowledge-base folder; `undefined` lists all and `null` lists the root. */
  folderId?: string | null
  /** Case-insensitive substring match on the knowledge base name. */
  search?: string
  sortBy?: V2KnowledgeBaseSortBy
  sortOrder?: ListSortOrder
  /** Page size. Omitted reads the whole set as one page. */
  limit?: number
  /** Keyset to resume after, from the previous page's `nextCursorKeys`. */
  cursorKeys?: CursorKey[]
}

/** `active` hides soft-deleted rows, `archived` shows only them, `all` filters neither. */
function knowledgeBaseScopeCondition(scope: KnowledgeBaseScope) {
  if (scope === 'all') return undefined
  return scope === 'archived'
    ? sql`${knowledgeBase.deletedAt} IS NOT NULL`
    : isNull(knowledgeBase.deletedAt)
}

/**
 * The base's own columns, without reading a single document. Every list shares this projection
 * so a column added to one can never be missing from another.
 */
async function readKnowledgeBaseRows(
  where: SQL | undefined,
  orderBy: SQL[],
  limit?: number
): Promise<ActiveKnowledgeBaseReference[]> {
  const query = db
    .select(ACTIVE_KNOWLEDGE_BASE_REFERENCE_FIELDS)
    .from(knowledgeBase)
    .where(where)
    .orderBy(...orderBy)
  const rows = limit === undefined ? await query : await query.limit(limit)
  return rows.map(toActiveKnowledgeBaseReference)
}

/**
 * Pages bases before counting the documents `access` admits, so a small page never counts the
 * rest of its workspace or another tenant's documents.
 */
async function readCountedKnowledgeBaseRows(
  where: SQL | undefined,
  orderBy: SQL[],
  limit: number | undefined,
  access: KnowledgeReadAccess
): Promise<
  Array<ActiveKnowledgeBaseReference & Pick<KnowledgeBaseWithCounts, 'docCount' | 'tokenCount'>>
> {
  const scope = 'get' in access ? await access.get() : access
  const rows = await readKnowledgeBaseRows(where, orderBy, limit)
  if (rows.length === 0) return []
  /**
   * The bases to count: an unpaged list is bounded by its own filter, a page by its row IDs.
   * Every count below runs once for the whole list, so a workspace with tens of thousands of
   * bases never turns into hundreds of per-batch round trips.
   */
  const subject =
    limit === undefined && where
      ? where
      : sql`${knowledgeBase.id} = ANY(${textArrayLiteral(rows.map((kb) => kb.id))})`
  const totals = await countDocumentsByKnowledgeBase(subject, knowledgeAccessCondition(scope))
  const counts = new Map(totals.map((total) => [total.knowledgeBaseId, total]))
  /**
   * The counts above already include everything the reader's stored ACL admits. Only a
   * provider can add documents a live source (GitHub, Confluence) authorizes beyond that.
   */
  const liveCounts =
    'get' in access ? await readLiveSourceDocumentCounts(subject, access) : undefined
  return rows.map((kb) => ({
    ...kb,
    docCount: (counts.get(kb.id)?.docCount ?? 0) + (liveCounts?.get(kb.id)?.docCount ?? 0),
    tokenCount: (counts.get(kb.id)?.tokenCount ?? 0) + (liveCounts?.get(kb.id)?.tokenCount ?? 0),
  }))
}

/**
 * Document totals per knowledge base for one access predicate, one row per base `subject`
 * selects from `knowledge_base` (zero when it has no readable documents).
 *
 * Each base is counted on its own. One grouped scan over many bases lets the planner
 * over-estimate their documents and AND the base index with bitmaps of every tenant's documents
 * (the shared-token ACL index, a partial index of unarchived documents) before it reads a row;
 * correlated on one base ID, each count reads only that base's index entries.
 *
 * Documents matching {@link documentAccessFollowsConnector} are counted per connector from the
 * index alone, with the predicate run once per connector on the group's smallest document ID;
 * checked one by one, the count grew with the base until the largest timed out. Every other
 * document is still checked on its own. `accessCondition` must therefore decide such documents
 * by their connector, as every access predicate does: a per-document filter here would count a
 * whole connector by one document.
 */
async function countDocumentsByKnowledgeBase(
  subject: SQL,
  accessCondition: SQL
): Promise<Array<{ knowledgeBaseId: string; docCount: number; tokenCount: number }>> {
  const inBase = and(eq(document.knowledgeBaseId, knowledgeBase.id), ...ACTIVE_DOCUMENT_CONDITIONS)
  const connectorGroups = db
    .select({
      representativeId: sql<string>`min(${document.id})`.as('representative_id'),
      docCount: count().as('group_doc_count'),
      tokenCount: sql<number>`sum(${document.tokenCount})`.as('group_token_count'),
    })
    .from(document)
    .where(and(inBase, documentAccessFollowsConnector()))
    .groupBy(document.connectorId)
    .as('connector_groups')
  const connectorTotals = db
    .select({
      docCount: sql<number>`COALESCE(SUM(${connectorGroups.docCount}), 0)`
        .mapWith(Number)
        .as('connector_doc_count'),
      tokenCount: sql<number>`COALESCE(SUM(${connectorGroups.tokenCount}), 0)`
        .mapWith(Number)
        .as('connector_token_count'),
    })
    .from(connectorGroups)
    .innerJoin(document, eq(document.id, connectorGroups.representativeId))
    .where(accessCondition)
    .as('connector_totals')
  const documentTotals = db
    .select({
      docCount: count().as('document_doc_count'),
      tokenCount: sql<number>`COALESCE(SUM(${document.tokenCount}), 0)`
        .mapWith(Number)
        .as('document_token_count'),
    })
    .from(document)
    .where(and(inBase, not(documentAccessFollowsConnector()), accessCondition))
    .as('document_totals')
  return db
    .select({
      knowledgeBaseId: knowledgeBase.id,
      docCount: sql<number>`${connectorTotals.docCount} + ${documentTotals.docCount}`.mapWith(
        Number
      ),
      tokenCount: sql<number>`${connectorTotals.tokenCount} + ${documentTotals.tokenCount}`.mapWith(
        Number
      ),
    })
    .from(knowledgeBase)
    .crossJoinLateral(connectorTotals)
    .crossJoinLateral(documentTotals)
    .where(subject)
}

/**
 * Totals for documents only a live source authorizes, on top of the reader's stored ACL.
 * The ordinary predicate is skipped because every caller has already counted it; candidate
 * discovery stays free of document metadata and returns nothing for a reader without
 * live-source credentials.
 */
async function readLiveSourceDocumentCounts(
  subject: SQL,
  access: KnowledgeAccessProvider
): Promise<Map<string, { docCount: number; tokenCount: number }>> {
  const counts = new Map<string, { docCount: number; tokenCount: number }>()
  let ordinary = true
  for await (const accessCondition of knowledgeReadAccessBatches(access, [
    subject,
    ...ACTIVE_DOCUMENT_CONDITIONS,
  ])) {
    if (ordinary) {
      ordinary = false
      continue
    }
    for (const row of await countDocumentsByKnowledgeBase(subject, accessCondition)) {
      const previous = counts.get(row.knowledgeBaseId)
      counts.set(row.knowledgeBaseId, {
        docCount: (previous?.docCount ?? 0) + Number(row.docCount),
        tokenCount: (previous?.tokenCount ?? 0) + Number(row.tokenCount),
      })
    }
  }
  return counts
}

async function attachConnectorTypes<Row extends ActiveKnowledgeBaseReference>(
  knowledgeBases: Row[]
): Promise<
  Array<Row & Pick<KnowledgeBaseSummary, 'connectorTypes' | 'hasPermissionScopedConnector'>>
> {
  const kbIds = knowledgeBases.map((kb) => kb.id)
  const connectorRows =
    kbIds.length > 0
      ? await db
          .select({
            knowledgeBaseId: knowledgeConnector.knowledgeBaseId,
            connectorType: knowledgeConnector.connectorType,
            accessMode: knowledgeConnector.accessMode,
          })
          .from(knowledgeConnector)
          .where(
            and(
              inArray(knowledgeConnector.knowledgeBaseId, kbIds),
              isNull(knowledgeConnector.archivedAt),
              isNull(knowledgeConnector.deletedAt),
              isNull(knowledgeConnector.restorableUntil)
            )
          )
      : []

  const connectorTypesByKb = new Map<string, string[]>()
  const memberScopedKbIds = new Set<string>()
  /** Mirrored ACLs scope documents whether or not the feature is on: off, they read as hidden, never as workspace-visible. */
  const mirroredKbIds = new Set<string>()
  for (const row of connectorRows) {
    const types = connectorTypesByKb.get(row.knowledgeBaseId) ?? []
    if (!types.includes(row.connectorType)) types.push(row.connectorType)
    connectorTypesByKb.set(row.knowledgeBaseId, types)
    if (row.accessMode === 'members') memberScopedKbIds.add(row.knowledgeBaseId)
    if (mirrorsSourceAcls(row.accessMode)) mirroredKbIds.add(row.knowledgeBaseId)
  }
  /**
   * A members-mode connector only scopes documents where the feature is on;
   * off, its documents read as workspace-visible and the base must say so.
   */
  const memberScopedWorkspaceIds = new Set(
    knowledgeBases
      .filter((kb) => memberScopedKbIds.has(kb.id) && kb.workspaceId)
      .map((kb) => kb.workspaceId as string)
  )
  for (const workspaceId of memberScopedWorkspaceIds) {
    if (await isKnowledgeMemberAccessAvailable({ workspaceId })) continue
    for (const kb of knowledgeBases) {
      if (kb.workspaceId === workspaceId) memberScopedKbIds.delete(kb.id)
    }
  }

  return knowledgeBases.map((kb) => ({
    ...kb,
    connectorTypes: connectorTypesByKb.get(kb.id) ?? [],
    hasPermissionScopedConnector: memberScopedKbIds.has(kb.id) || mirroredKbIds.has(kb.id),
  }))
}

/**
 * Lists active knowledge bases in one canonical workspace after application
 * authorization. Unlike the legacy user-oriented query, this never widens the
 * scope to workspace-less rows and never depends on a human permission join.
 */
export async function getWorkspaceKnowledgeBases(
  workspaceId: string,
  scope: KnowledgeBaseScope | undefined,
  options: GetKnowledgeBasesOptions & { countsFor: KnowledgeReadAccess }
): Promise<{ data: KnowledgeBaseWithCounts[]; nextCursorKeys: CursorKey[] | null }>
export async function getWorkspaceKnowledgeBases(
  workspaceId: string,
  scope?: KnowledgeBaseScope,
  options?: GetKnowledgeBasesOptions
): Promise<{ data: KnowledgeBaseSummary[]; nextCursorKeys: CursorKey[] | null }>
export async function getWorkspaceKnowledgeBases(
  workspaceId: string,
  scope: KnowledgeBaseScope = 'active',
  options?: GetKnowledgeBasesOptions
): Promise<{ data: KnowledgeBaseSummary[]; nextCursorKeys: CursorKey[] | null }> {
  const {
    countsFor,
    folderId,
    search,
    sortBy = 'createdAt',
    sortOrder = 'asc',
    limit,
    cursorKeys,
  } = options ?? {}
  const keys = KNOWLEDGE_BASE_SORTS[sortBy]
  const where = and(
    eq(knowledgeBase.workspaceId, workspaceId),
    knowledgeBaseScopeCondition(scope),
    folderId === undefined
      ? undefined
      : folderId === null
        ? isNull(knowledgeBase.folderId)
        : eq(knowledgeBase.folderId, folderId),
    searchFilter(knowledgeBase.name, search),
    resumeKeyset(keys, cursorKeys, sortOrder)
  )
  const orderBy = listOrderBy(keysetColumns(keys), sortOrder)

  /**
   * An unpaged read is unbounded, matching the sibling internal lists (`listTables`, workspace
   * files). A row cap could only ever fire for a caller that did not ask for a page — the one
   * kind with no cursor to respond with — so it can only turn a slow list into a 500.
   */
  const readLimit = limit === undefined ? undefined : limit + 1

  const rows: ActiveKnowledgeBaseReference[] = countsFor
    ? await readCountedKnowledgeBaseRows(where, orderBy, readLimit, countsFor)
    : await readKnowledgeBaseRows(where, orderBy, readLimit)
  const page = keysetPage(keys, rows, limit)
  return {
    data: await attachConnectorTypes(page.data),
    nextCursorKeys: page.nextCursorKeys,
  }
}

/**
 * Create a new knowledge base
 */
export async function createKnowledgeBase(
  data: CreateKnowledgeBaseData,
  requestId: string
): Promise<KnowledgeBaseWithCounts> {
  const hasPermission = await getUserEntityPermissions(data.userId, 'workspace', data.workspaceId)
  if (hasPermission !== 'admin' && hasPermission !== 'write') {
    throw new KnowledgeBasePermissionError(
      'User does not have permission to create knowledge bases in this workspace'
    )
  }

  return createAuthorizedKnowledgeBase(data, requestId)
}

/**
 * Persists a knowledge base for an already-authorized application use case, or
 * for the background runner one dispatches. Other callers must use
 * {@link createKnowledgeBase}. `id` is for a caller that minted the id earlier.
 */
export async function createAuthorizedKnowledgeBase(
  data: Omit<CreateKnowledgeBaseData, 'workspaceId'> & ResourceOwner & { id?: string },
  requestId: string
): Promise<KnowledgeBaseWithCounts> {
  const scope = resourceScopeFromOwner(data)
  const owner = resourceScopeColumns(scope)
  const kbId = data.id ?? generateId()
  const now = new Date()

  await assertKnowledgeBaseFolder(data.folderId, owner.workspaceId)

  const folderId = data.folderId ?? null

  const newKnowledgeBase = {
    id: kbId,
    name: data.name,
    isSearchIndex: data.isSearchIndex ?? false,
    description: data.description ?? null,
    ...owner,
    folderId,
    userId: data.userId,
    tokenCount: 0,
    embeddingModel: data.embeddingModel,
    embeddingDimension: data.embeddingDimension,
    chunkingConfig: data.chunkingConfig,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
  }

  const duplicate = await db
    .select({ id: knowledgeBase.id })
    .from(knowledgeBase)
    .where(
      and(
        resourceScopeCondition(knowledgeBase, scope),
        eq(knowledgeBase.name, data.name),
        isNull(knowledgeBase.deletedAt)
      )
    )
    .limit(1)

  if (duplicate.length > 0) {
    throw new KnowledgeBaseConflictError(data.name)
  }

  try {
    await db.insert(knowledgeBase).values(newKnowledgeBase)
  } catch (error: unknown) {
    if (getPostgresErrorCode(error) === '23505') {
      throw new KnowledgeBaseConflictError(data.name)
    }
    throw error
  }

  logger.info(`Created knowledge base: ${data.name} (${kbId})`, { requestId })

  return {
    id: kbId,
    userId: data.userId,
    name: data.name,
    description: data.description ?? null,
    tokenCount: 0,
    embeddingModel: data.embeddingModel,
    embeddingDimension: data.embeddingDimension,
    chunkingConfig: data.chunkingConfig,
    createdAt: now,
    updatedAt: now,
    deletedAt: null,
    ...owner,
    folderId,
    docCount: 0,
    connectorTypes: [],
    hasPermissionScopedConnector: false,
  }
}

/**
 * Updates a knowledge base and returns it without document totals; a surface that shows them
 * reads them through {@link attachKnowledgeBaseConnectors} as its caller.
 */
export async function updateKnowledgeBase(
  knowledgeBaseId: string,
  updates: {
    name?: string
    description?: string
    workspaceId?: string
    folderId?: string | null
    chunkingConfig?: ChunkingConfig
  },
  requestId: string,
  options?: { actorUserId?: string; assertedWorkspaceId?: string }
): Promise<ActiveKnowledgeBaseReference> {
  if (updates.workspaceId !== undefined && !updates.workspaceId) {
    throw new OrchestrationError('validation', 'Workspace ID is required')
  }

  const now = new Date()
  const updateData: Partial<typeof knowledgeBase.$inferInsert> = {
    updatedAt: now,
  }

  if (updates.name !== undefined) updateData.name = updates.name
  if (updates.description !== undefined) updateData.description = updates.description
  if (updates.workspaceId !== undefined) updateData.workspaceId = updates.workspaceId
  if (updates.folderId !== undefined) updateData.folderId = updates.folderId
  if (updates.chunkingConfig !== undefined) {
    /**
     * Projected field by field rather than assigned whole, so every member of
     * {@link ChunkingConfig} is named here: `strategy` and `strategyOptions`
     * used to survive only because structural typing let them ride on an
     * object typed as the three size fields, and the first destructure of
     * those three would have dropped them silently.
     */
    const { maxSize, minSize, overlap, strategy, strategyOptions } = updates.chunkingConfig
    updateData.chunkingConfig = filterUndefined({
      maxSize,
      minSize,
      overlap,
      strategy,
      strategyOptions,
    })
  }

  if (updates.workspaceId !== undefined && !options?.actorUserId) {
    throw new KnowledgeBasePermissionError(
      'actorUserId is required to change a knowledge base workspace'
    )
  }

  /**
   * Folder admission is resolved against the workspace the knowledge base will end up in,
   * before the transaction opens — same posture as the permission and storage lookups below,
   * which deliberately keep external reads off a pooled transaction connection.
   *
   * A workspace change without an explicit folder needs no lookup here: the storage block
   * below already reads the current row, and re-roots from there.
   */
  if (updates.folderId !== undefined) {
    let effectiveWorkspaceId: string | null | undefined = updates.workspaceId
    if (effectiveWorkspaceId === undefined) {
      const [snapshot] = await db
        .select({ workspaceId: knowledgeBase.workspaceId })
        .from(knowledgeBase)
        .where(
          and(
            eq(knowledgeBase.id, knowledgeBaseId),
            isNull(knowledgeBase.deletedAt),
            options?.assertedWorkspaceId
              ? eq(knowledgeBase.workspaceId, options.assertedWorkspaceId)
              : undefined
          )
        )
        .limit(1)
      if (!snapshot) {
        throw new KnowledgeBaseNotFoundError(knowledgeBaseId)
      }
      effectiveWorkspaceId = snapshot.workspaceId
    }
    await assertKnowledgeBaseFolder(updates.folderId, effectiveWorkspaceId)
  }

  /**
   * Resolve transfer admission before opening the transaction. The locked KB
   * row below revalidates this source snapshot; a concurrent move is an error
   * instead of silently falling back to newly observed payer data.
   */
  let storageMove: KnowledgeBaseStorageMove | undefined
  if (updates.workspaceId !== undefined) {
    const [kbSnapshot] = await db
      .select({
        workspaceId: knowledgeBase.workspaceId,
        organizationId: knowledgeBase.organizationId,
        userId: knowledgeBase.userId,
        folderId: knowledgeBase.folderId,
      })
      .from(knowledgeBase)
      .where(
        and(
          eq(knowledgeBase.id, knowledgeBaseId),
          isNull(knowledgeBase.deletedAt),
          options?.assertedWorkspaceId
            ? eq(knowledgeBase.workspaceId, options.assertedWorkspaceId)
            : undefined
        )
      )
      .limit(1)
    if (!kbSnapshot) {
      throw new KnowledgeBaseNotFoundError(knowledgeBaseId)
    }
    if (!kbSnapshot.workspaceId) {
      throw new KnowledgeBasePermissionError(
        'Only workspace knowledge bases can move between workspaces'
      )
    }
    const sourceWorkspaceId = kbSnapshot.workspaceId
    const destinationWorkspaceId = updates.workspaceId

    /**
     * Folders never cross workspaces, so a workspace move would leave the row pointing at a
     * folder the destination cannot render — an active knowledge base nobody can reach.
     * Land it at the destination root unless the caller named a folder itself.
     */
    if (
      updates.folderId === undefined &&
      kbSnapshot.folderId &&
      destinationWorkspaceId !== sourceWorkspaceId
    ) {
      updateData.folderId = null
    }

    if (sourceWorkspaceId !== destinationWorkspaceId) {
      const [sourceContext, destinationContext] = await Promise.all([
        resolveStorageBillingContext(sourceWorkspaceId),
        resolveStorageBillingContext(destinationWorkspaceId),
      ])
      storageMove = {
        sourceWorkspaceId,
        sourceContext,
        destinationContext,
      }
    }
  }

  /**
   * The target permission is also resolved before the transaction so no
   * external permission lookup holds a pooled transaction connection.
   */
  const targetWorkspacePermission = updates.workspaceId
    ? await getUserEntityPermissions(
        options?.actorUserId as string,
        'workspace',
        updates.workspaceId
      )
    : null

  let destinationUpdatedUsage: number | undefined
  try {
    destinationUpdatedUsage = await db.transaction(async (tx) => {
      const [currentKb] = await tx
        .select({
          workspaceId: knowledgeBase.workspaceId,
          organizationId: knowledgeBase.organizationId,
          userId: knowledgeBase.userId,
          isSearchIndex: knowledgeBase.isSearchIndex,
        })
        .from(knowledgeBase)
        .where(
          and(
            eq(knowledgeBase.id, knowledgeBaseId),
            isNull(knowledgeBase.deletedAt),
            options?.assertedWorkspaceId
              ? eq(knowledgeBase.workspaceId, options.assertedWorkspaceId)
              : undefined
          )
        )
        .for('update')
        .limit(1)

      if (!currentKb) {
        throw new KnowledgeBaseNotFoundError(knowledgeBaseId)
      }

      if (
        currentKb.isSearchIndex &&
        updates.workspaceId !== undefined &&
        updates.workspaceId !== currentKb.workspaceId
      ) {
        throw new KnowledgeBasePermissionError('The search index must stay in its workspace')
      }

      if (storageMove && (currentKb.workspaceId ?? null) !== storageMove.sourceWorkspaceId) {
        throw new Error(
          `Knowledge base ${knowledgeBaseId} workspace changed; retry with fresh storage billing contexts`
        )
      }

      if (updates.workspaceId !== undefined) {
        const currentWorkspaceId = currentKb.workspaceId ?? null
        const targetWorkspaceId = updates.workspaceId

        if (
          targetWorkspaceId !== currentWorkspaceId &&
          targetWorkspacePermission !== 'write' &&
          targetWorkspacePermission !== 'admin'
        ) {
          throw new KnowledgeBasePermissionError(
            'User does not have permission on the target workspace'
          )
        }
      }

      if (
        storageMove &&
        (await findKnowledgeBasesWithWorkInFlightInTx(tx, [knowledgeBaseId])).size > 0
      ) {
        throw new KnowledgeBaseBusyError()
      }

      if (updates.name !== undefined) {
        const effectiveWorkspaceId =
          updates.workspaceId !== undefined ? updates.workspaceId : currentKb.workspaceId

        if (effectiveWorkspaceId) {
          const duplicate = await tx
            .select({ id: knowledgeBase.id })
            .from(knowledgeBase)
            .where(
              and(
                eq(knowledgeBase.workspaceId, effectiveWorkspaceId),
                eq(knowledgeBase.name, updates.name),
                isNull(knowledgeBase.deletedAt),
                ne(knowledgeBase.id, knowledgeBaseId)
              )
            )
            .limit(1)

          if (duplicate.length > 0) {
            throw new KnowledgeBaseConflictError(updates.name)
          }
        }
      }

      /**
       * Storage lock order for a move is KB, sorted workspaces, sorted user
       * payers, then sorted organization payers. The accounting helpers own the
       * workspace/payer portion and keep same-payer moves aggregate-neutral.
       */
      let transferUpdatedUsage: number | undefined
      if (storageMove) {
        const billableBytes = await readKnowledgeBaseStorageBytesInTx(tx, knowledgeBaseId)
        transferUpdatedUsage = await applyStorageUsageDeltasInTx(tx, {
          workspaceDeltas: [
            { context: storageMove.sourceContext, deltaBytes: -billableBytes },
            { context: storageMove.destinationContext, deltaBytes: billableBytes },
          ],
          legacyDeltas: [],
        })
      }

      await tx
        .update(knowledgeBase)
        .set(updateData)
        .where(
          and(
            eq(knowledgeBase.id, knowledgeBaseId),
            isNull(knowledgeBase.deletedAt),
            options?.assertedWorkspaceId
              ? eq(knowledgeBase.workspaceId, options.assertedWorkspaceId)
              : undefined
          )
        )

      /** Move only bindings currently owned by this KB's workspace. */
      if (updates.workspaceId !== undefined) {
        const currentWorkspaceId = currentKb.workspaceId ?? null
        const targetWorkspaceId = updates.workspaceId

        if (currentWorkspaceId && targetWorkspaceId !== currentWorkspaceId) {
          await rebindKnowledgeBaseFilesInTx(tx, {
            knowledgeBaseId,
            sourceWorkspaceId: currentWorkspaceId,
            targetWorkspaceId,
          })
        }
      }

      return transferUpdatedUsage
    })
  } catch (error: unknown) {
    if (getPostgresErrorCode(error) === '23505' && updates.name !== undefined) {
      throw new KnowledgeBaseConflictError(updates.name)
    }
    throw error
  }

  if (storageMove && destinationUpdatedUsage !== undefined) {
    const sourcePayer = storageMove.sourceContext.billingEntity
    const destinationPayer = storageMove.destinationContext.billingEntity
    if (sourcePayer.type !== destinationPayer.type || sourcePayer.id !== destinationPayer.id) {
      void maybeNotifyStorageLimitForBillingContext(
        storageMove.destinationContext,
        destinationUpdatedUsage
      )
    }
  }

  const [updated] = await db
    .select(ACTIVE_KNOWLEDGE_BASE_REFERENCE_FIELDS)
    .from(knowledgeBase)
    .where(
      and(
        eq(knowledgeBase.id, knowledgeBaseId),
        isNull(knowledgeBase.deletedAt),
        options?.assertedWorkspaceId
          ? eq(knowledgeBase.workspaceId, options.assertedWorkspaceId)
          : undefined
      )
    )
    .limit(1)

  if (!updated) {
    throw new KnowledgeBaseNotFoundError(knowledgeBaseId)
  }

  logger.info(`Updated knowledge base: ${knowledgeBaseId}`, { requestId })

  return toActiveKnowledgeBaseReference(updated)
}

/**
 * Display names for knowledge bases that live in `workspaceId`, keyed by id.
 *
 * Scoped by workspace in the query rather than checked afterwards, so an id belonging to another
 * tenant resolves to nothing at all. Deliberately narrower than
 * {@link getActiveKnowledgeBaseReference}, which reads every column a use case needs.
 */
export async function getKnowledgeBaseNames(
  knowledgeBaseIds: readonly string[],
  workspaceId: string
): Promise<Map<string, string>> {
  if (knowledgeBaseIds.length === 0) return new Map()

  const rows = await db
    .select({ id: knowledgeBase.id, name: knowledgeBase.name })
    .from(knowledgeBase)
    .where(
      and(
        inArray(knowledgeBase.id, [...new Set(knowledgeBaseIds)]),
        eq(knowledgeBase.workspaceId, workspaceId),
        isNull(knowledgeBase.deletedAt)
      )
    )

  return new Map(rows.map((row) => [row.id, row.name]))
}

/**
 * Canonical identity and configuration for application authorization and retrieval.
 * Reading a reference never scans the base's documents to compute display counts.
 */
export async function getActiveKnowledgeBaseReference(
  knowledgeBaseId: string
): Promise<ActiveKnowledgeBaseReference | null> {
  const [row] = await db
    .select(ACTIVE_KNOWLEDGE_BASE_REFERENCE_FIELDS)
    .from(knowledgeBase)
    .where(and(eq(knowledgeBase.id, knowledgeBaseId), isNull(knowledgeBase.deletedAt)))
    .limit(1)

  return row ? toActiveKnowledgeBaseReference(row) : null
}

/** Loads active references in one statement while preserving requested order and missing entries. */
export async function getActiveKnowledgeBaseReferences(
  knowledgeBaseIds: readonly string[]
): Promise<Array<ActiveKnowledgeBaseReference | null>> {
  if (knowledgeBaseIds.length === 0) return []
  if (knowledgeBaseIds.length === 1)
    return [await getActiveKnowledgeBaseReference(knowledgeBaseIds[0])]

  const rows = await db
    .select(ACTIVE_KNOWLEDGE_BASE_REFERENCE_FIELDS)
    .from(knowledgeBase)
    .where(
      and(
        inArray(knowledgeBase.id, [...new Set(knowledgeBaseIds)]),
        isNull(knowledgeBase.deletedAt)
      )
    )
  const byId = new Map(rows.map((row) => [row.id, toActiveKnowledgeBaseReference(row)]))
  return knowledgeBaseIds.map((id) => byId.get(id) ?? null)
}

/**
 * The knowledge base with its connector summary and the document totals `access` can see, for
 * the surfaces that show them. Kept off {@link getActiveKnowledgeBaseReference} so every
 * operation that only resolves its context pays for neither the count nor the connector read.
 */
export async function attachKnowledgeBaseConnectors(
  base: ActiveKnowledgeBaseReference,
  access: KnowledgeReadAccess
): Promise<KnowledgeBaseWithCounts> {
  const subject = eq(knowledgeBase.id, base.id)
  const scope = 'get' in access ? await access.get() : access
  const [ordinary] = await countDocumentsByKnowledgeBase(subject, knowledgeAccessCondition(scope))
  const live = 'get' in access ? await readLiveSourceDocumentCounts(subject, access) : undefined
  const [withConnectors] = await attachConnectorTypes([
    {
      ...base,
      docCount: Number(ordinary?.docCount ?? 0) + (live?.get(base.id)?.docCount ?? 0),
      tokenCount: (ordinary?.tokenCount ?? 0) + (live?.get(base.id)?.tokenCount ?? 0),
    },
  ])
  return withConnectors
}

/**
 * Delete a knowledge base (soft delete)
 *
 * `options.archivedAt` lets a bulk caller stamp every row it archives with one shared
 * timestamp, which is how the folder cascade later identifies exactly what it archived and
 * restores that set and nothing else. Mirrors `archiveWorkflow`'s option of the same name.
 * Defaults to now, so single-KB callers are unaffected.
 */
export async function deleteKnowledgeBase(
  knowledgeBaseId: string,
  requestId: string,
  options?: { archivedAt?: Date; assertedWorkspaceId?: string; allowSearchIndexDelete?: boolean }
): Promise<void> {
  const now = options?.archivedAt ?? new Date()

  await db.transaction(async (tx) => {
    const [owner] = await tx
      .select({ organizationId: knowledgeBase.organizationId })
      .from(knowledgeBase)
      .where(eq(knowledgeBase.id, knowledgeBaseId))
      .limit(1)
    if (owner?.organizationId) await lockOrganizationSearchApproval(tx, owner.organizationId)
    /**
     * Soft deletion leaves the referenced key intact. Allow embedding inserts to
     * take their foreign-key KEY SHARE lock while holding a document row lock,
     * so they can finish before we archive that document without a lock cycle.
     */
    const [locked] = await tx
      .select({
        id: knowledgeBase.id,
        workspaceId: knowledgeBase.workspaceId,
        organizationId: knowledgeBase.organizationId,
        isSearchIndex: knowledgeBase.isSearchIndex,
      })
      .from(knowledgeBase)
      .where(
        and(
          eq(knowledgeBase.id, knowledgeBaseId),
          isNull(knowledgeBase.deletedAt),
          options?.assertedWorkspaceId
            ? eq(knowledgeBase.workspaceId, options.assertedWorkspaceId)
            : undefined
        )
      )
      .limit(1)
      .for('no key update')
    if (!locked) throw new KnowledgeBaseNotFoundError(knowledgeBaseId)
    if (locked.isSearchIndex && !options?.allowSearchIndexDelete) {
      throw new KnowledgeBasePermissionError('Only workspace admins can delete the search index')
    }

    await tx
      .update(knowledgeBase)
      .set({
        deletedAt: now,
        updatedAt: now,
      })
      .where(
        and(
          eq(knowledgeBase.id, knowledgeBaseId),
          isNull(knowledgeBase.deletedAt),
          options?.assertedWorkspaceId
            ? eq(knowledgeBase.workspaceId, options.assertedWorkspaceId)
            : undefined
        )
      )

    await tx
      .update(document)
      .set({
        archivedAt: now,
      })
      .where(
        and(
          eq(document.knowledgeBaseId, knowledgeBaseId),
          isNull(document.archivedAt),
          isNull(document.deletedAt)
        )
      )

    await tx
      .update(knowledgeConnector)
      .set({
        archivedAt: now,
        status: 'paused',
        updatedAt: now,
      })
      .where(
        and(
          eq(knowledgeConnector.knowledgeBaseId, knowledgeBaseId),
          isNull(knowledgeConnector.archivedAt),
          isNull(knowledgeConnector.deletedAt)
        )
      )
  })

  logger.info(`Soft deleted knowledge base: ${knowledgeBaseId}`, { requestId })
}

/**
 * Restore a soft-deleted knowledge base and its graph children.
 * Clears archivedAt on children that were archived as part of the KB snapshot.
 * Does NOT revive children that were directly deleted (deletedAt set).
 */
export async function restoreKnowledgeBase(
  knowledgeBaseId: string,
  requestId: string,
  options?: { restoringFolderIds?: ReadonlySet<string> }
): Promise<void> {
  const [kb] = await db
    .select({
      id: knowledgeBase.id,
      name: knowledgeBase.name,
      deletedAt: knowledgeBase.deletedAt,
      workspaceId: knowledgeBase.workspaceId,
      organizationId: knowledgeBase.organizationId,
      folderId: knowledgeBase.folderId,
    })
    .from(knowledgeBase)
    .where(eq(knowledgeBase.id, knowledgeBaseId))
    .limit(1)

  if (!kb) {
    throw new KnowledgeBaseNotFoundError(knowledgeBaseId)
  }

  if (!kb.deletedAt) {
    throw new OrchestrationError('conflict', 'Knowledge base is not archived')
  }

  if (kb.workspaceId) {
    const { getWorkspaceWithOwner } = await import('@/lib/workspaces/permissions/utils')
    const ws = await getWorkspaceWithOwner(kb.workspaceId)
    if (!ws || ws.archivedAt) {
      throw new OrchestrationError(
        'conflict',
        'Cannot restore knowledge base into an archived workspace'
      )
    }
  }

  /**
   * Restoring a knowledge base whose folder is still archived would file it under a folder
   * the Knowledge page never renders, leaving an active row nobody can reach. Re-root it
   * instead — the same treatment `restoreFolder` gives a folder with an archived parent.
   * `restoringFolderIds` exempts the folder subtree this restore is part of, which is still
   * archived at the moment the cascade calls in.
   */
  const restoredFolderId = await resolveRestoredFolderId(
    kb.folderId,
    kb.workspaceId,
    'knowledge_base',
    options?.restoringFolderIds
  )

  /**
   * A concurrent create/rename can commit the same active name after `generateRestoreName`'s check
   * (MVCC) and before this transaction commits. Retries pick a new random suffix; 23505 is still
   * mapped to {@link KnowledgeBaseConflictError} if exhaustion occurs.
   */
  const maxUniqueViolationRetries = 8
  let attemptedRestoreName = ''

  for (let attempt = 0; attempt < maxUniqueViolationRetries; attempt++) {
    attemptedRestoreName = ''
    try {
      await db.transaction(async (tx) => {
        if (kb.organizationId) await lockOrganizationSearchApproval(tx, kb.organizationId)
        const [locked] = await tx
          .select({ deletedAt: knowledgeBase.deletedAt })
          .from(knowledgeBase)
          .where(eq(knowledgeBase.id, knowledgeBaseId))
          .for('no key update')
        if (!locked?.deletedAt) {
          throw new OrchestrationError('conflict', 'Knowledge base is not archived')
        }

        attemptedRestoreName = await generateRestoreName(kb.name, async (candidate) => {
          if (!kb.workspaceId) return false
          const [match] = await tx
            .select({ id: knowledgeBase.id })
            .from(knowledgeBase)
            .where(
              and(
                eq(knowledgeBase.workspaceId, kb.workspaceId),
                eq(knowledgeBase.name, candidate),
                isNull(knowledgeBase.deletedAt)
              )
            )
            .limit(1)
          return !!match
        })

        const now = new Date()

        await tx
          .update(knowledgeBase)
          .set({
            deletedAt: null,
            updatedAt: now,
            name: attemptedRestoreName,
            folderId: restoredFolderId,
          })
          .where(eq(knowledgeBase.id, knowledgeBaseId))

        /**
         * A document the unused document review archived stays archived until restored itself. So
         * does the unfilled placeholder of a workspace fork copy, which only finishing the copy may
         * activate: it has no file, and not the base's deletion time, which deleting the base gives
         * every document it archives.
         */
        await tx
          .update(document)
          .set({ archivedAt: null })
          .where(
            and(
              eq(document.knowledgeBaseId, knowledgeBaseId),
              isNotNull(document.archivedAt),
              isNull(document.deletedAt),
              or(
                isNotNull(document.storageKey),
                ne(document.fileUrl, ''),
                eq(document.archivedAt, locked.deletedAt)
              ),
              notExists(
                tx
                  .select({ id: documentReview.documentId })
                  .from(documentReview)
                  .where(
                    and(
                      eq(documentReview.documentId, document.id),
                      isNotNull(documentReview.archivedAt)
                    )
                  )
              )
            )
          )

        /** A connector detached before the archive keeps its release fence; only its documents return. */
        await tx
          .update(knowledgeConnector)
          .set({
            archivedAt: null,
            status: sql`CASE WHEN ${knowledgeConnector.detachedAt} IS NULL THEN 'active' ELSE ${knowledgeConnector.status} END`,
            updatedAt: now,
          })
          .where(
            and(
              eq(knowledgeConnector.knowledgeBaseId, knowledgeBaseId),
              isNotNull(knowledgeConnector.archivedAt),
              isNull(knowledgeConnector.deletedAt)
            )
          )
      })
      break
    } catch (error: unknown) {
      if (getPostgresConstraintName(error) === 'kb_workspace_search_index_unique') {
        throw new OrchestrationError(
          'conflict',
          'This workspace already has an active search index'
        )
      }
      if (getPostgresErrorCode(error) !== '23505') {
        throw error
      }
      if (attempt === maxUniqueViolationRetries - 1) {
        throw new KnowledgeBaseConflictError(attemptedRestoreName || kb.name)
      }
    }
  }

  logger.info(`Restored knowledge base: ${knowledgeBaseId} as "${attemptedRestoreName}"`, {
    requestId,
  })
}
