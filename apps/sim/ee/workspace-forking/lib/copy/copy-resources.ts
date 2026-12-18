import { db } from '@sim/db'
import {
  customTools,
  document,
  documentReview,
  embedding,
  embeddingSecretProvenance,
  knowledgeBase,
  knowledgeBaseTagDefinitions,
  mcpServers,
  permissions,
  skill,
  skillMember,
  tableViews,
  userTableDefinitions,
  userTableRowSecretProvenance,
  userTableRows,
  workflowMcpServer,
  workspaceFiles,
} from '@sim/db/schema'
import { createLogger } from '@sim/logger'
import { sha256Hex } from '@sim/security/hash'
import { mapWithConcurrency } from '@sim/utils/concurrency'
import { getErrorMessage } from '@sim/utils/errors'
import { generateId } from '@sim/utils/id'
import { isRecordLike, omit } from '@sim/utils/object'
import {
  and,
  asc,
  eq,
  exists,
  gt,
  inArray,
  isNotNull,
  isNull,
  not,
  or,
  type SQL,
  sql,
} from 'drizzle-orm'
import {
  decrementStorageUsageForBillingContextInTx,
  incrementStorageUsageForBillingContextInTx,
  resolveStorageBillingContext,
  type StorageBillingContext,
} from '@/lib/billing/storage'
import { generateRequestId } from '@/lib/core/utils/request'
import type { DbOrTx } from '@/lib/db/types'
import {
  type DurableSecretProvenance,
  hashDurableSecretProvenanceValue,
} from '@/lib/execution/durable-secret-provenance'
import { WORKSPACE_ACCESS_TOKEN } from '@/lib/knowledge/access/types'
import {
  connectorIndexingCondition,
  requiresConnectorIndexing,
} from '@/lib/knowledge/connectors/indexing-policy'
import {
  createKnowledgeDocumentSourceValue,
  type KnowledgeDocumentSourceValue,
  loadKnowledgeDocumentDurableSecretProvenance,
  readBoundKnowledgeEmbeddingSecretProvenance,
  rebindKnowledgeDocumentSecretProvenance,
  replaceKnowledgeDocumentSecretProvenanceInTx,
} from '@/lib/knowledge/secret-provenance'
import { DEFAULT_TABLE_VIEW_NAME } from '@/lib/table/constants'
import { generateTableId } from '@/lib/table/ids'
import { keyBetween } from '@/lib/table/order-key'
import {
  classifyTableRowSecretProvenanceForCopy,
  TABLE_ROW_SECRET_PROVENANCE_VERSION,
} from '@/lib/table/rows/secret-provenance'
import type { TableSchema } from '@/lib/table/types'
import {
  deleteFile,
  downloadFile,
  headObject,
  uploadFile,
} from '@/lib/uploads/core/storage-service'
import {
  type KnowledgeBaseFileOwnership,
  recordKnowledgeBaseFileOwnership,
} from '@/lib/uploads/server/metadata'
import { MAX_FILE_SIZE } from '@/lib/uploads/utils/validation'
import {
  type ForkReferenceResolver,
  rewriteEnvRefsInText,
} from '@/lib/workflows/references/remap-references'
import { resolveForkFolderMapping } from '@/ee/workspace-forking/lib/copy/copy-workflows'
import {
  assertForkCopyActive,
  bindForkCopyEmbeddings,
  completeForkCopyResource,
  type ForkCopyControl,
  rethrowForkCopyInterruption,
} from '@/ee/workspace-forking/lib/copy/progress'
import {
  deleteCopiedResourceMappingsByTargets,
  type ForkMappingUpsert,
  type ForkResourceType,
  persistCopiedResourceMappings,
} from '@/ee/workspace-forking/lib/mapping/mapping-store'
import type { ForkBlockIdResolver } from '@/ee/workspace-forking/lib/remap/block-identity'
import {
  type ForkContentRefMaps,
  rewriteForkContentRefs,
  rewriteForkResourceUrls,
} from '@/ee/workspace-forking/lib/remap/remap-content-refs'
import { remapForkTableWorkflowGroups } from '@/ee/workspace-forking/lib/remap/remap-table-groups'

const logger = createLogger('WorkspaceForkCopyResources')

/** Page size for the post-transaction bulk content copy (keyset-paginated). */
const CONTENT_PAGE = 500
const PROVENANCE_CONTENT_PAGE = 8
const MAX_FORK_PROVENANCE_ENTRIES = 10_000
const MAX_FORK_PROVENANCE_BYTES = 8 * 1024 * 1024

function isForkProvenancePageWithinBudget(sidecars: readonly { entries: unknown }[]): boolean {
  let entries = 0
  let bytes = 0
  try {
    for (const sidecar of sidecars) {
      entries += Array.isArray(sidecar.entries) ? sidecar.entries.length : 0
      bytes += Buffer.byteLength(JSON.stringify(sidecar.entries ?? []), 'utf8')
      if (entries > MAX_FORK_PROVENANCE_ENTRIES || bytes > MAX_FORK_PROVENANCE_BYTES) return false
    }
    return true
  } catch {
    return false
  }
}

/**
 * Max documents copied concurrently within one KB page. Bounds fan-out (blob copy + per-doc
 * embedding paging) so a large page doesn't issue every request at once; the keyset loop still
 * processes one page at a time, so peak concurrency stays at this cap regardless of KB size.
 */
const KB_DOCUMENT_COPY_CONCURRENCY = 5
export const FORK_DOCUMENT_ID_PATTERN = '^fork_document_[0-9a-f]{40}$'

function deriveCopyIdentity(
  kind: 'document' | 'embedding' | 'table_row',
  targetId: string,
  sourceId: string
): string {
  const digest = sha256Hex(`${kind}:${targetId}:${sourceId}`).slice(0, 40)
  return `fork_${kind}_${digest}`
}

/**
 * Stable legacy key prefix for a copied KB document. New blobs append their content digest so
 * retries of different source snapshots cannot overwrite one another; the unsuffixed form remains
 * valid for copies finalized by an older worker during a rolling deployment.
 */
function deriveKbDocumentStorageKey(childDocumentId: string, contentHash?: string): string {
  const prefix = `kb/fork-${childDocumentId}`
  return contentHash ? `${prefix}-${contentHash}` : prefix
}

function isKbDocumentStorageKey(key: string, childDocumentId: string): boolean {
  const prefix = deriveKbDocumentStorageKey(childDocumentId)
  if (key === prefix) return true
  if (!key.startsWith(`${prefix}-`)) return false
  return /^[0-9a-f]{64}$/.test(key.slice(prefix.length + 1))
}

interface TargetDocumentExpectation {
  childDocumentId: string
  childKnowledgeBaseId: string
}

interface TargetDocumentState {
  id: string
  knowledgeBaseId: string
  storageKey: string | null
  archivedAt: Date | null
  deletedAt: Date | null
}

function validateTargetDocumentState(
  row: TargetDocumentState,
  expected: TargetDocumentExpectation
): 'active' | 'archived' {
  if (row.id !== expected.childDocumentId) {
    throw new Error(`Copied document ${row.id} has an unexpected identity`)
  }
  if (row.knowledgeBaseId !== expected.childKnowledgeBaseId || row.deletedAt) {
    throw new Error(`Copied document ${row.id} has conflicting storage identity`)
  }
  if (row.storageKey !== null && !isKbDocumentStorageKey(row.storageKey, row.id)) {
    throw new Error(`Copied document ${row.id} has conflicting storage`)
  }
  return row.archivedAt ? 'archived' : 'active'
}

/**
 * Max copied skill bodies rewritten concurrently within one keyset page. Bounds the per-skill
 * re-read + UPDATE fan-out so a page of copied skills doesn't issue every write at once; the keyset
 * loop still processes one page at a time, so peak concurrency stays at this cap.
 */
const SKILL_REWRITE_CONCURRENCY = 5

export interface CopyResourcesParams {
  tx: DbOrTx
  sourceWorkspaceId: string
  childWorkspaceId: string
  userId: string
  now: Date
  /** Source resource ids selected for copy, by kind. */
  selection: {
    customTools: string[]
    skills: string[]
    /** External MCP servers, copied as config rows (fork-only; sync resolves them by mapping). */
    mcpServers: string[]
    workflowMcpServers: string[]
    tables: string[]
    knowledgeBases: string[]
  }
  /** source workflow id -> child workflow id, for table workflow-group remap. */
  workflowIdMap: Map<string, string>
  /**
   * Source KB-document ids referenced by the copied workflows (document-selector values +
   * nested `documentId` tool params). Documents in this set whose parent KB is being copied
   * get a placeholder row + a persisted `knowledge_document` id map inside the transaction, so
   * the reference remaps to the copied document instead of being cleared. Defaults to none.
   */
  referencedDocumentIds?: string[]
  /**
   * Resolve a source env-var name to its target name, so a copied custom tool's `code` (which
   * embeds `{{ENV}}` refs) is rewritten when a sync renames an env var. Provided by promote (the
   * plan resolver); omitted by fork-create, which preserves env names verbatim (no rewrite).
   */
  resolveEnvName?: (key: string) => string | null | undefined
  /**
   * Resolve a source block id to its target block id for copied tables' workflow-group
   * `outputs[].blockId`. Promote passes the SAME persisted-pair resolver its workflow writes
   * use (on push the parent keeps its ORIGINAL block ids, never the derive); fork-create
   * omits it, defaulting to the deterministic derive (a fresh child has no pairs).
   */
  resolveBlockId?: ForkBlockIdResolver
  /** Canonical fork-edge orientation for document identities completed by the background copy. */
  documentMappingContext: ForkDocumentMappingContext
}

interface ForkDocumentMappingContext {
  edgeChildWorkspaceId: string
  sourceIsParent: boolean
}

interface ForkContentPlanEntry {
  sourceId: string
  childId: string
}

/**
 * A KB to copy post-commit, plus the source-document -> child-document id map for the
 * documents that were pre-created as placeholders in the transaction (referenced by copied
 * workflows). The content phase fills those exact child ids (and copies the rest fresh) so a
 * remapped `document-selector` reference can never dangle.
 */
interface ForkContentKbEntry extends ForkContentPlanEntry {
  documentIdMap: Record<string, string>
}

/**
 * A copied skill whose body's in-content references (`sim:` links + embedded file URLs) are
 * rewritten post-commit. Only the child id is carried: the child row is inserted in the fork tx
 * with the SOURCE body copied IN-DB (never materialized in app memory or embedded in the job
 * payload), and the content phase RE-READS the body keyset-paginated to rewrite it best-effort so
 * it points at the copied child resources (an unmapped target degrades to a graceful broken link,
 * never an FK/subblock reference).
 */
interface ForkContentSkillEntry {
  childId: string
}

/**
 * A single source document copied into an EXISTING (already-mapped, not copied this sync) target
 * KB - the sync-only "document into mapped KB" path (U-docs). The placeholder row is inserted in
 * the promote tx at `childDocId` under `childKnowledgeBaseId`; the content phase fills its
 * embeddings (and re-keys its blob) best-effort. Distinct from {@link ForkContentKbEntry}, which
 * copies a whole KB's documents - here only the referenced documents are placed, since the KB
 * itself already exists in the target with its own documents.
 */
export interface ForkContentDocumentEntry {
  sourceDocId: string
  childDocId: string
  childKnowledgeBaseId: string
  /**
   * Source blob fields retained in the serialized payload for rolling-deploy and queued-job
   * compatibility. Current workers re-read the live source row before copying it.
   */
  storageKey: string | null
  fileUrl: string
  fileSize: number
  filename: string
  mimeType: string
}

/** Bulk content to copy AFTER the fork transaction commits (best-effort, batched). */
export interface ForkContentPlan {
  sourceWorkspaceId: string
  childWorkspaceId: string
  /** Initiating user, recorded as the owner of copied KB-document blob bindings in the child. */
  userId: string
  tables: ForkContentPlanEntry[]
  knowledgeBases: ForkContentKbEntry[]
  skills: ForkContentSkillEntry[]
  /** Documents copied into an already-existing target KB (sync-only; empty at fork create). */
  documents: ForkContentDocumentEntry[]
  /**
   * Optional only so workers deployed during a rollout can still consume already-queued payloads.
   * Every newly planned fork/sync includes it.
   */
  documentMappingContext?: ForkDocumentMappingContext
}

/**
 * A resource whose post-commit content fill failed, so every reference to it must be cleared.
 * A table carries its child definition id; a KB carries its child id (dropping it cascade-removes
 * its documents + embeddings) and the child ids of the document placeholders pre-created in the
 * fork tx, so `document-selector` references clear too. A standalone `knowledge-document` (a doc
 * copied into an existing target KB) carries its child id and that KB's - dropping that one row (its
 * embeddings cascade) without touching the existing KB. A `file` carries the COPIED child storage
 * key whose blob duplication failed: its `file-upload` references are cleared so no block points at
 * a missing object. Unlike the others, a failed file drops no row - the metadata row is left so the
 * user can re-upload the blob.
 */
export type ForkFailedResource =
  | { kind: 'table'; childId: string }
  | { kind: 'knowledge-base'; childId: string; documentChildIds: string[] }
  | { kind: 'knowledge-document'; childId: string; childKnowledgeBaseId: string }
  | { kind: 'file'; childKey: string }

/** Display names of the copied resources, by kind, for the fork activity report. */
export interface ForkCopiedResourceNames {
  tables: string[]
  knowledgeBases: string[]
  customTools: string[]
  skills: string[]
  mcpServers: string[]
  workflowMcpServers: string[]
}

export interface CopyResourcesResult {
  /** source resource id -> child resource id, keyed by fork resource type. */
  idMap: Map<ForkResourceType, Map<string, string>>
  /** Identity mapping rows to persist for every copied resource. */
  mappingEntries: ForkMappingUpsert[]
  /** Heavy row/document/embedding content to copy post-commit. */
  contentPlan: ForkContentPlan
  /** Names of the copied resources, by kind, for the fork report breakdown. */
  names: ForkCopiedResourceNames
  /**
   * source folder id -> target folder id for every family mirrored here (tables, knowledge
   * bases). Merged by the caller with the workflow and file maps for content-ref rewriting.
   */
  folderIdMap: Map<string, string>
}

function setId(idMap: Map<ForkResourceType, Map<string, string>>, type: ForkResourceType) {
  let map = idMap.get(type)
  if (!map) {
    map = new Map()
    idMap.set(type, map)
  }
  return map
}

/**
 * Child `skill` insert whose `content` is a correlated subquery (copied server-side from the source
 * row) rather than a materialized string, so the fork tx never pulls skill bodies into app memory -
 * see the skeleton skill copy in {@link copyForkResourceContainers}.
 */
type SkillSkeletonInsert = Omit<typeof skill.$inferInsert, 'content'> & { content: SQL }

/**
 * Copy the selected resources' **container rows** into the child workspace inside
 * the fork transaction: custom tools, skills, and MCP server configs (each a
 * single row), plus table definitions and knowledge-base rows with their tag
 * definitions (bounded per KB) but without their bulk rows / documents /
 * embeddings. This keeps the fork transaction bounded to
 * O(selected resources) single-row writes. The heavy content (table rows, KB
 * documents + embeddings) is returned as a {@link ForkContentPlan} for
 * {@link copyForkResourceContent} to copy best-effort after commit. Secrets are
 * never copied: MCP OAuth tokens are omitted (re-auth required) and KB connectors
 * are not copied (the child is a content snapshot without live sync).
 *
 * Because the child gets no connector, connector-MANAGED documents are not copied
 * either - only hand-uploaded ones. A detached copy is unreachable by the sync engine
 * (which keys off `connector_id`), so re-attaching a connector in the child would layer
 * a fresh generation on top of it instead of updating it. See {@link copyForkResourceContent}.
 */
export async function copyForkResourceContainers(
  params: CopyResourcesParams
): Promise<CopyResourcesResult> {
  const { tx, sourceWorkspaceId, childWorkspaceId, userId, now, selection, workflowIdMap } = params
  const referencedDocumentIds = params.referencedDocumentIds ?? []
  const resolveEnvName = params.resolveEnvName
  const idMap = new Map<ForkResourceType, Map<string, string>>()
  const mappingEntries: ForkMappingUpsert[] = []
  /**
   * Mirrored folder ids across every family copied here. Table and knowledge-base folders live
   * in disjoint trees, and folder ids are globally unique, so merging them into one map is
   * unambiguous and lets callers rewrite `sim:folder/<id>` refs in a single pass.
   */
  const folderIdMap = new Map<string, string>()
  const contentPlan: ForkContentPlan = {
    sourceWorkspaceId,
    childWorkspaceId,
    userId,
    tables: [],
    knowledgeBases: [],
    skills: [],
    documents: [],
    documentMappingContext: params.documentMappingContext,
  }
  const names: ForkCopiedResourceNames = {
    tables: [],
    knowledgeBases: [],
    customTools: [],
    skills: [],
    mcpServers: [],
    workflowMcpServers: [],
  }

  const record = (type: ForkResourceType, sourceId: string, childId: string) => {
    setId(idMap, type).set(sourceId, childId)
    mappingEntries.push({
      resourceType: type,
      parentResourceId: sourceId,
      childResourceId: childId,
    })
  }

  if (selection.customTools.length > 0) {
    const rows = await tx
      .select()
      .from(customTools)
      .where(
        and(
          inArray(customTools.id, selection.customTools),
          eq(customTools.workspaceId, sourceWorkspaceId)
        )
      )
    const inserts: (typeof customTools.$inferInsert)[] = []
    for (const row of rows) {
      const childId = generateId()
      inserts.push({
        ...row,
        id: childId,
        workspaceId: childWorkspaceId,
        userId,
        // The code column is copied verbatim, so a `{{ENV}}` ref in it would stay stale when a
        // sync renames the env var. Rewrite those refs through the env-name resolver (subblock
        // values are already remapped by the reference transform). Fork-create passes no resolver,
        // preserving env names by default.
        ...(resolveEnvName && typeof row.code === 'string'
          ? { code: rewriteEnvRefsInText(row.code, resolveEnvName) }
          : {}),
        createdAt: now,
        updatedAt: now,
      })
      record('custom_tool', row.id, childId)
      names.customTools.push(row.title)
    }
    if (inserts.length > 0) await tx.insert(customTools).values(inserts)
  }

  if (selection.skills.length > 0) {
    // Select every skill column EXCEPT `content`: the body (capped at 50 KB each, up to 2000 skills)
    // is copied server-side via the correlated subquery below, so it is never materialized in app
    // memory while the fork tx holds its locks - nor carried in the background-job payload.
    const rows = await tx
      .select({
        id: skill.id,
        workspaceId: skill.workspaceId,
        userId: skill.userId,
        name: skill.name,
        description: skill.description,
        createdAt: skill.createdAt,
        updatedAt: skill.updatedAt,
      })
      .from(skill)
      .where(and(inArray(skill.id, selection.skills), eq(skill.workspaceId, sourceWorkspaceId)))
    const inserts: SkillSkeletonInsert[] = []
    const childSkillIdBySource = new Map<string, string>()
    for (const row of rows) {
      const childId = generateId()
      inserts.push({
        ...row,
        id: childId,
        workspaceId: childWorkspaceId,
        userId,
        // Copy the body straight from the source row in-DB (never through app memory). Re-read and
        // rewritten post-commit (see copyForkResourceContent), out of the locked fork tx.
        content: sql`(SELECT ${skill.content} FROM ${skill} WHERE ${skill.id} = ${row.id})`,
        createdAt: now,
        updatedAt: now,
      })
      childSkillIdBySource.set(row.id, childId)
      record('skill', row.id, childId)
      contentPlan.skills.push({ childId })
      names.skills.push(row.name)
    }
    if (inserts.length > 0) {
      await tx.insert(skill).values(inserts)

      // Copy editor grants for users who are members of the child workspace.
      // Workspace admins need no rows — they are derived editors in the child
      // too (mirrors credential member propagation otherwise).
      const memberRows = await tx
        .select({
          skillId: skillMember.skillId,
          userId: skillMember.userId,
        })
        .from(skillMember)
        .innerJoin(
          permissions,
          and(
            eq(permissions.userId, skillMember.userId),
            eq(permissions.entityType, 'workspace'),
            eq(permissions.entityId, childWorkspaceId)
          )
        )
        .where(inArray(skillMember.skillId, Array.from(childSkillIdBySource.keys())))
      const memberInserts = memberRows.flatMap((member) => {
        const childSkillId = childSkillIdBySource.get(member.skillId)
        if (!childSkillId) return []
        return [
          {
            id: generateId(),
            skillId: childSkillId,
            userId: member.userId,
            createdAt: now,
            updatedAt: now,
          },
        ]
      })
      if (memberInserts.length > 0) {
        await tx
          .insert(skillMember)
          .values(memberInserts)
          .onConflictDoNothing({ target: [skillMember.skillId, skillMember.userId] })
      }
    }
  }

  if (selection.mcpServers.length > 0) {
    const rows = await tx
      .select()
      .from(mcpServers)
      .where(
        and(
          inArray(mcpServers.id, selection.mcpServers),
          eq(mcpServers.workspaceId, sourceWorkspaceId),
          isNull(mcpServers.deletedAt)
        )
      )
    // Copy external MCP servers as CONFIG rows: transport/url/headers (and pre-registered OAuth
    // client info) verbatim - the forking admin can already read them in the source. OAuth
    // tokens (`mcp_server_oauth`) are never copied: an oauth-auth server lands disconnected in
    // the child until re-authorized. Runtime status resets to a clean slate - the tool cache is
    // workspace-keyed, so the child's first tool-selector open / execution re-discovers tools
    // fresh; subblock tool SELECTIONS remap onto the copied server id (tool names carry over).
    // `{{ENV}}` refs in the url/headers are rewritten through the env-name resolver when a sync
    // renames an env var (fork passes no resolver - names preserve verbatim), mirroring the
    // custom-tool `code` rewrite.
    const rewriteEnv = (value: string): string =>
      resolveEnvName ? rewriteEnvRefsInText(value, resolveEnvName) : value
    const inserts: (typeof mcpServers.$inferInsert)[] = []
    for (const row of rows) {
      const childId = generateId()
      const headers = isRecordLike(row.headers)
        ? Object.fromEntries(
            Object.entries(row.headers).map(([key, value]) => [
              key,
              typeof value === 'string' ? rewriteEnv(value) : value,
            ])
          )
        : row.headers
      inserts.push({
        ...row,
        id: childId,
        workspaceId: childWorkspaceId,
        createdBy: userId,
        url: typeof row.url === 'string' ? rewriteEnv(row.url) : row.url,
        headers,
        // Normalize legacy `http`/`sse` transports to the only supported value so a
        // forked row never carries a transport the API contract would reject.
        transport: 'streamable-http',
        connectionStatus: 'disconnected',
        lastConnected: null,
        lastError: null,
        statusConfig: { consecutiveFailures: 0, lastSuccessfulDiscovery: null },
        toolCount: 0,
        lastToolsRefresh: null,
        totalRequests: 0,
        lastUsed: null,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      record('mcp_server', row.id, childId)
      names.mcpServers.push(row.name)
    }
    if (inserts.length > 0) await tx.insert(mcpServers).values(inserts)
  }

  if (selection.workflowMcpServers.length > 0) {
    const rows = await tx
      .select()
      .from(workflowMcpServer)
      .where(
        and(
          inArray(workflowMcpServer.id, selection.workflowMcpServers),
          eq(workflowMcpServer.workspaceId, sourceWorkspaceId),
          isNull(workflowMcpServer.deletedAt)
        )
      )
    // Copy workflow-publishing MCP servers as config-only shells: the server definition
    // (name/description/visibility) with NO `workflow_mcp_tool` rows attached - the child's
    // attachments are seeded by the chat/attachment carry-over and re-derived on deploy. The
    // shell copy IS recorded in the fork resource map (`workflow_mcp_server` identity), so a
    // later sync can mirror `workflow_mcp_tool` attachments onto the mapped counterpart.
    const inserts: (typeof workflowMcpServer.$inferInsert)[] = []
    for (const row of rows) {
      const childId = generateId()
      inserts.push({
        ...row,
        id: childId,
        workspaceId: childWorkspaceId,
        createdBy: userId,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      record('workflow_mcp_server', row.id, childId)
      names.workflowMcpServers.push(row.name)
    }
    if (inserts.length > 0) await tx.insert(workflowMcpServer).values(inserts)
  }

  if (selection.tables.length > 0) {
    const definitions = await tx
      .select()
      .from(userTableDefinitions)
      .where(
        and(
          inArray(userTableDefinitions.id, selection.tables),
          eq(userTableDefinitions.workspaceId, sourceWorkspaceId),
          isNull(userTableDefinitions.archivedAt)
        )
      )
    const sourceViews =
      definitions.length > 0
        ? await tx
            .select()
            .from(tableViews)
            .where(
              and(
                inArray(
                  tableViews.tableId,
                  definitions.map((definition) => definition.id)
                ),
                eq(tableViews.workspaceId, sourceWorkspaceId)
              )
            )
        : []
    const sourceViewsByTable = new Map<string, typeof sourceViews>()
    for (const view of sourceViews) {
      const views = sourceViewsByTable.get(view.tableId) ?? []
      views.push(view)
      sourceViewsByTable.set(view.tableId, views)
    }
    const { folderIdMap: tableFolderIdMap } = await resolveForkFolderMapping({
      tx,
      sourceWorkspaceId,
      targetWorkspaceId: childWorkspaceId,
      userId,
      now,
      resourceType: 'table',
      contentFolderIds: definitions.map((definition) => definition.folderId),
    })
    for (const [source, target] of tableFolderIdMap) folderIdMap.set(source, target)

    const inserts: (typeof userTableDefinitions.$inferInsert)[] = []
    const viewInserts: (typeof tableViews.$inferInsert)[] = []
    for (const definition of definitions) {
      const childTableId = generateTableId()
      const remappedSchema = remapForkTableWorkflowGroups(
        definition.schema as TableSchema,
        workflowIdMap,
        params.resolveBlockId
      )
      inserts.push({
        ...definition,
        id: childTableId,
        workspaceId: childWorkspaceId,
        /**
         * `folder_id` is a global id with no workspace in it, so the spread above would leave
         * the child's table pointing at a folder owned by the SOURCE workspace — invisible in
         * the fork, and mutated from under it if the source later deletes that folder
         * (`ON DELETE SET NULL`). Remap it onto the mirrored target subtree instead; an
         * unmapped folder re-roots the table.
         */
        folderId: definition.folderId ? (tableFolderIdMap.get(definition.folderId) ?? null) : null,
        schema: remappedSchema,
        createdBy: userId,
        rowsVersion: 0,
        // Start at 0 - the row-count trigger counts the rows the content copy actually
        // inserts, so a failed/partial copy never advertises the source's count.
        rowCount: 0,
        // Locks are workspace-local governance and never transit a fork edge —
        // mirrors `copy-workflows.ts` writing `locked: false`. Inheriting them
        // would hand the fork owner a frozen workspace they may lack admin to
        // unlock. Reset explicitly since the spread above copies every column.
        schemaLocked: false,
        insertLocked: false,
        updateLocked: false,
        deleteLocked: false,
        archivedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      const views = sourceViewsByTable.get(definition.id) ?? []
      for (const view of views) {
        viewInserts.push({
          ...view,
          id: generateId(),
          tableId: childTableId,
          workspaceId: childWorkspaceId,
          createdBy: userId,
          createdAt: now,
          updatedAt: now,
        })
      }
      if (!views.some((view) => view.isDefault)) {
        viewInserts.push({
          id: generateId(),
          tableId: childTableId,
          workspaceId: childWorkspaceId,
          name: DEFAULT_TABLE_VIEW_NAME,
          config: definition.metadata ?? {},
          isDefault: true,
          createdBy: userId,
          createdAt: now,
          updatedAt: now,
        })
      }
      record('table', definition.id, childTableId)
      contentPlan.tables.push({ sourceId: definition.id, childId: childTableId })
      names.tables.push(definition.name)
    }
    if (inserts.length > 0) await tx.insert(userTableDefinitions).values(inserts)
    if (viewInserts.length > 0) await tx.insert(tableViews).values(viewInserts)
  }

  if (selection.knowledgeBases.length > 0) {
    const bases = await tx
      .select()
      .from(knowledgeBase)
      .where(
        and(
          inArray(knowledgeBase.id, selection.knowledgeBases),
          eq(knowledgeBase.workspaceId, sourceWorkspaceId),
          connectorIndexingCondition(),
          isNull(knowledgeBase.deletedAt)
        )
      )
    const { folderIdMap: kbFolderIdMap } = await resolveForkFolderMapping({
      tx,
      sourceWorkspaceId,
      targetWorkspaceId: childWorkspaceId,
      userId,
      now,
      resourceType: 'knowledge_base',
      contentFolderIds: bases.map((base) => base.folderId),
    })
    for (const [source, target] of kbFolderIdMap) folderIdMap.set(source, target)

    const inserts: (typeof knowledgeBase.$inferInsert)[] = []
    const kbEntryBySourceId = new Map<string, ForkContentKbEntry>()
    for (const base of bases) {
      const childKbId = generateId()
      inserts.push({
        ...base,
        id: childKbId,
        workspaceId: childWorkspaceId,
        /** Same reasoning as the table copy above: remapped, never carried across verbatim. */
        folderId: base.folderId ? (kbFolderIdMap.get(base.folderId) ?? null) : null,
        userId,
        deletedAt: null,
        createdAt: now,
        updatedAt: now,
      })
      record('knowledge_base', base.id, childKbId)
      const entry: ForkContentKbEntry = { sourceId: base.id, childId: childKbId, documentIdMap: {} }
      contentPlan.knowledgeBases.push(entry)
      kbEntryBySourceId.set(base.id, entry)
      names.knowledgeBases.push(base.name)
    }
    if (inserts.length > 0) await tx.insert(knowledgeBase).values(inserts)

    // Copy each source KB's tag definitions to its child so tagged documents keep a working tag
    // schema: the copied documents carry tag VALUES in their slot columns, and both tag-filter
    // search and documentTags writes resolve display names through these definition rows (a copy
    // without them 400s / throws on every defined tag). Fresh ids, child KB id, all other columns
    // verbatim - nothing persists a tag-definition id (workflow state, documents, and fork
    // mappings all reference tags by display name / slot), so no id map is recorded.
    if (kbEntryBySourceId.size > 0) {
      const tagDefinitions = await tx
        .select()
        .from(knowledgeBaseTagDefinitions)
        .where(
          inArray(knowledgeBaseTagDefinitions.knowledgeBaseId, Array.from(kbEntryBySourceId.keys()))
        )
      const tagDefinitionInserts: (typeof knowledgeBaseTagDefinitions.$inferInsert)[] = []
      for (const definition of tagDefinitions) {
        const childKbId = kbEntryBySourceId.get(definition.knowledgeBaseId)?.childId
        if (!childKbId) continue
        tagDefinitionInserts.push({
          ...definition,
          id: generateId(),
          knowledgeBaseId: childKbId,
        })
      }
      if (tagDefinitionInserts.length > 0) {
        await tx.insert(knowledgeBaseTagDefinitions).values(tagDefinitionInserts)
      }
    }

    // Pre-create placeholder document rows for the documents the copied workflows
    // reference, at child ids generated inside the transaction, so each
    // `document-selector` reference can be remapped to a valid copied document rather
    // than cleared. Only documents whose parent KB is in this copy (FK-safe: the KB
    // rows were just inserted above) are placed; the heavy content (embeddings + blob)
    // is filled at these exact ids by the post-commit content phase.
    await createForkDocumentPlaceholders({
      tx,
      kbIdMap: idMap.get('knowledge_base') ?? new Map(),
      kbEntryBySourceId,
      referencedDocumentIds,
      now,
      record,
    })
  }

  return { idMap, mappingEntries, contentPlan, names, folderIdMap }
}

/**
 * Insert placeholder {@link document} rows in the child KBs for the referenced documents
 * whose parent KB is being copied, recording the `knowledge_document` source->child id map.
 * Each deterministic placeholder is archived with no storage key and zero bytes, so it is
 * non-billable until {@link copyForkResourceContent} activates it atomically with accounting.
 * Documents whose parent KB is not copied are skipped, leaving their references to be cleared.
 *
 * Connector-managed documents are skipped for the same reason {@link copyForkResourceContent}
 * excludes them from the bulk copy - a detached snapshot the child's connector would duplicate.
 * Skipping them HERE too is what keeps the two sides consistent: a placeholder with no content
 * phase behind it would stay archived forever while its persisted `knowledge_document` mapping
 * pointed at it. Their references clear like any other uncopied document's.
 */
async function createForkDocumentPlaceholders(params: {
  tx: DbOrTx
  kbIdMap: Map<string, string>
  kbEntryBySourceId: Map<string, ForkContentKbEntry>
  referencedDocumentIds: string[]
  now: Date
  record: (type: ForkResourceType, sourceId: string, childId: string) => void
}): Promise<void> {
  const { tx, kbIdMap, kbEntryBySourceId, referencedDocumentIds, now, record } = params
  if (referencedDocumentIds.length === 0 || kbIdMap.size === 0) return

  const docs = await tx
    .select()
    .from(document)
    .where(
      and(
        inArray(document.id, referencedDocumentIds),
        inArray(document.knowledgeBaseId, Array.from(kbIdMap.keys())),
        isNull(document.connectorId),
        isNull(document.deletedAt),
        isNull(document.archivedAt)
      )
    )

  const inserts: (typeof document.$inferInsert)[] = []
  for (const doc of docs) {
    const childKbId = kbIdMap.get(doc.knowledgeBaseId)
    const kbEntry = kbEntryBySourceId.get(doc.knowledgeBaseId)
    if (!childKbId || !kbEntry) continue
    const childDocId = deriveCopyIdentity('document', childKbId, doc.id)
    inserts.push({
      ...doc,
      id: childDocId,
      knowledgeBaseId: childKbId,
      connectorId: null,
      storageKey: null,
      fileUrl: '',
      fileSize: 0,
      deletedAt: null,
      archivedAt: now,
      acl: [WORKSPACE_ACCESS_TOKEN],
    })
    record('knowledge_document', doc.id, childDocId)
    kbEntry.documentIdMap[doc.id] = childDocId
  }
  if (inserts.length > 0) await tx.insert(document).values(inserts)
}

/**
 * Plan the copy of documents referenced by the synced workflows whose parent knowledge base is
 * ALREADY mapped to an existing target KB (not copied this sync) but the document itself is not
 * mapped. For each, insert a placeholder document row into that existing target KB and return:
 *  - `documents`: content entries for the post-commit embeddings/blob fill,
 *  - `docIdMap`: source->child document id map (to augment the resolver so the `document-selector`
 *    reference remaps to the copy instead of being cleared),
 *  - `mappingEntries`: `knowledge_document` rows to persist (so a re-sync resolves the copy).
 *
 * FK-safe: the target KB is one the resolver returns (existence-checked via `validTargetIdsByKind`),
 * and the placeholder insert is a bounded, non-billable in-tx write with no object-storage I/O.
 * Documents whose parent KB is being copied THIS sync are handled by
 * {@link createForkDocumentPlaceholders} under that copied KB and are excluded here via
 * `alreadyCopiedSourceDocIds`. A referenced document whose parent KB is not mapped at all is left
 * untouched, so its reference is cleared as before. Connector-managed documents are excluded for
 * the reason given on {@link copyForkResourceContent} - and the exclusion matters MORE here, since
 * the target KB is an existing one that may already run its own connector over the same source.
 * Candidates must live in `sourceWorkspaceId`: the ids come from workflow state and caller-supplied
 * dependent values, so an id from another workspace is skipped rather than copied.
 */
export async function planForkMappedKbDocumentCopies(params: {
  tx: DbOrTx
  sourceWorkspaceId: string
  resolver: ForkReferenceResolver
  referencedDocumentIds: string[]
  alreadyCopiedSourceDocIds: Set<string>
  now: Date
}): Promise<{
  documents: ForkContentDocumentEntry[]
  docIdMap: Map<string, string>
  mappingEntries: ForkMappingUpsert[]
}> {
  const { tx, sourceWorkspaceId, resolver, referencedDocumentIds, alreadyCopiedSourceDocIds, now } =
    params
  const documents: ForkContentDocumentEntry[] = []
  const docIdMap = new Map<string, string>()
  const mappingEntries: ForkMappingUpsert[] = []

  // A doc whose parent KB is being copied this sync is placed under that copied KB (skip via
  // alreadyCopiedSourceDocIds); a doc that already resolves was mapped by a prior sync (skip via
  // the resolver). Everything else is a candidate to copy into its (existing) mapped target KB.
  const candidateIds = referencedDocumentIds.filter(
    (id) => !alreadyCopiedSourceDocIds.has(id) && resolver('knowledge-document', id) == null
  )
  if (candidateIds.length === 0) return { documents, docIdMap, mappingEntries }

  const docs = await tx
    .select()
    .from(document)
    .where(
      and(
        inArray(document.id, candidateIds),
        exists(
          tx
            .select({ id: knowledgeBase.id })
            .from(knowledgeBase)
            .where(
              and(
                eq(knowledgeBase.id, document.knowledgeBaseId),
                eq(knowledgeBase.workspaceId, sourceWorkspaceId),
                connectorIndexingCondition(),
                isNull(knowledgeBase.deletedAt)
              )
            )
        ),
        isNull(document.connectorId),
        isNull(document.deletedAt),
        isNull(document.archivedAt)
      )
    )

  const candidates = docs.flatMap((doc) => {
    const targetKbId = resolver('knowledge-base', doc.knowledgeBaseId)
    if (targetKbId == null) return []
    return [{ doc, targetKbId, childDocId: deriveCopyIdentity('document', targetKbId, doc.id) }]
  })
  if (candidates.length === 0) return { documents, docIdMap, mappingEntries }
  const targets = await tx
    .select({ id: knowledgeBase.id })
    .from(knowledgeBase)
    .where(
      and(
        inArray(knowledgeBase.id, [...new Set(candidates.map(({ targetKbId }) => targetKbId))]),
        connectorIndexingCondition(),
        isNull(knowledgeBase.deletedAt)
      )
    )
    .for('share')
  const targetIds = new Set(targets.map(({ id }) => id))
  const planned = candidates.filter(({ targetKbId }) => targetIds.has(targetKbId))
  const existingTargets =
    planned.length === 0
      ? []
      : await tx
          .select({
            id: document.id,
            knowledgeBaseId: document.knowledgeBaseId,
            storageKey: document.storageKey,
            archivedAt: document.archivedAt,
            deletedAt: document.deletedAt,
            reviewArchivedAt: documentReview.archivedAt,
          })
          .from(document)
          .leftJoin(documentReview, eq(documentReview.documentId, document.id))
          .where(
            inArray(
              document.id,
              planned.map(({ childDocId }) => childDocId)
            )
          )
  const existingTargetById = new Map(existingTargets.map((target) => [target.id, target]))
  const inserts: (typeof document.$inferInsert)[] = []
  for (const { doc, targetKbId, childDocId } of planned) {
    // The parent KB must already exist in the target. The resolver returns a target KB id only
    // for a mapped, still-existing KB (validTargetIdsByKind), so this is FK-safe; a doc whose KB
    // isn't mapped resolves null here and is left for its reference to be cleared.
    const existingTarget = existingTargetById.get(childDocId)
    const expectedTarget = {
      childDocumentId: childDocId,
      childKnowledgeBaseId: targetKbId,
    }
    const existingTargetState = existingTarget
      ? validateTargetDocumentState(existingTarget, expectedTarget)
      : null
    if (!existingTarget) {
      inserts.push({
        ...doc,
        id: childDocId,
        knowledgeBaseId: targetKbId,
        connectorId: null,
        storageKey: null,
        fileUrl: '',
        fileSize: 0,
        deletedAt: null,
        archivedAt: now,
        acl: [WORKSPACE_ACCESS_TOKEN],
      })
    }
    docIdMap.set(doc.id, childDocId)
    mappingEntries.push({
      resourceType: 'knowledge_document',
      parentResourceId: doc.id,
      childResourceId: childDocId,
    })
    // An unused document review archives a finished copy, which is not an unfilled placeholder.
    if (
      !existingTarget ||
      (existingTargetState === 'archived' && !existingTarget.reviewArchivedAt)
    ) {
      documents.push({
        sourceDocId: doc.id,
        childDocId,
        childKnowledgeBaseId: targetKbId,
        storageKey: doc.storageKey,
        fileUrl: doc.fileUrl,
        fileSize: doc.fileSize,
        filename: doc.filename,
        mimeType: doc.mimeType,
      })
    }
  }
  if (inserts.length > 0) await tx.insert(document).values(inserts)
  return { documents, docIdMap, mappingEntries }
}

/**
 * Recursively rewrite the in-workspace resource URLs stored in a copied table row's `data` jsonb
 * (column -> value), so resource-chip cells keep resolving after a cross-workspace copy. Fast-rejects
 * a string without `/workspace/` before any regex, and returns the same reference when nothing
 * changed (so only rows with a rewritten cell allocate a new `data` object).
 */
function remapTableRowResourceUrls(value: unknown, maps: ForkContentRefMaps): unknown {
  if (typeof value === 'string') {
    if (!value.includes('/workspace/')) return value
    return rewriteForkResourceUrls(value, maps)
  }
  if (Array.isArray(value)) {
    let changed = false
    const next = value.map((item) => {
      const remapped = remapTableRowResourceUrls(item, maps)
      if (remapped !== item) changed = true
      return remapped
    })
    return changed ? next : value
  }
  if (isRecordLike(value)) {
    let changed = false
    const next: Record<string, unknown> = {}
    for (const [key, item] of Object.entries(value)) {
      const remapped = remapTableRowResourceUrls(item, maps)
      if (remapped !== item) changed = true
      next[key] = remapped
    }
    return changed ? next : value
  }
  return value
}

/**
 * Copy the heavy resource content described by a {@link ForkContentPlan} AFTER the
 * fork transaction has committed: table rows, and KB documents + embeddings. Reads
 * and writes are keyset-paginated so peak memory is bounded to one page, and each
 * resource is copied in its own short statements (never one long transaction).
 * Best-effort: a failure on one resource is logged and the others continue - the
 * fork itself (workflows + container rows) already succeeded. Copied skill bodies are
 * RE-READ (keyset-paginated) and rewritten here too (`contentRefMaps`), out of the locked
 * fork tx; that rewrite is an in-content link fixup, so a failure degrades to a broken link
 * and never fails a resource.
 */
export async function copyForkResourceContent(params: {
  contentPlan: ForkContentPlan
  /** In-content reference maps for rewriting copied skill bodies post-commit (best-effort). */
  contentRefMaps?: ForkContentRefMaps
  requestId?: string
  control?: ForkCopyControl
}): Promise<{ copied: number; failed: number; failures: ForkFailedResource[] }> {
  const { contentPlan, contentRefMaps, control, requestId = generateRequestId() } = params
  const { childWorkspaceId, userId } = contentPlan

  let copiedResources = 0
  let failedResources = 0
  const failures: ForkFailedResource[] = []
  let billingContext: StorageBillingContext | null = null
  const getBillingContext = async (): Promise<StorageBillingContext> => {
    billingContext ??= await resolveStorageBillingContext(childWorkspaceId)
    return billingContext
  }
  /**
   * Drop the persisted `knowledge_document` identity for a copied document that will not exist,
   * so a later sync resolves the reference afresh instead of to a row the cleanup removes.
   * Isolated like the rest of the post-commit phase: a mapping-cleanup failure is logged, never
   * rethrown, since the caller is already reporting the document as failed.
   */
  const dropCopiedDocumentMapping = async (childDocumentId: string): Promise<void> => {
    assertForkCopyActive(control)
    const mappingContext = contentPlan.documentMappingContext
    if (!mappingContext) return
    try {
      await deleteCopiedResourceMappingsByTargets({
        executor: db,
        edgeChildWorkspaceId: mappingContext.edgeChildWorkspaceId,
        sourceIsParent: mappingContext.sourceIsParent,
        targets: [{ resourceType: 'knowledge_document', resourceId: childDocumentId }],
      })
    } catch (mappingCleanupError) {
      rethrowForkCopyInterruption(mappingCleanupError, control)
      logger.error('Failed to clean mapping for a failed copied document', {
        requestId,
        childDocumentId,
        error: getErrorMessage(mappingCleanupError),
      })
    }
  }
  /**
   * Find the placeholders a worker from before this exclusion (a rolling deploy) planned for
   * connector-managed documents, drop their persisted identities, and return the child ids to
   * report as failed documents - the page query no longer returns their sources, so nothing
   * would ever fill them, leaving archived empty rows that a mapping and a remapped
   * `document-selector` still resolve to.
   *
   * Keyed on the SOURCE being connector-managed, which is deterministic: such a document can
   * never become copyable, so this cannot race a concurrent attempt sitting between
   * {@link ensureKbDocumentPlaceholder} and {@link finalizeKbDocument} (a "planned but unfilled"
   * sweep would).
   *
   * Best-effort, like the count above: this probe runs on EVERY copied KB that has referenced
   * documents, while the state it repairs exists only inside a rollout window. Letting a
   * transient failure reach the KB's catch would delete an otherwise-complete copy and clear
   * every reference to it - far worse, and far more likely, than the dangling placeholder it
   * guards against. A failure is logged loudly and leaves that pre-existing state in place.
   */
  const reconcileStalePlannedDocuments = async (kb: ForkContentKbEntry): Promise<string[]> => {
    const plannedSourceIds = Object.keys(kb.documentIdMap)
    if (plannedSourceIds.length === 0) return []
    try {
      const stalePlanned = await db
        .select({ id: document.id })
        .from(document)
        .where(and(inArray(document.id, plannedSourceIds), isNotNull(document.connectorId)))
      const staleChildIds: string[] = []
      for (const { id } of stalePlanned) {
        const childDocumentId = kb.documentIdMap[id]
        if (!childDocumentId) continue
        // Left in `documentIdMap` deliberately: if the KB itself later fails, its failure lists
        // the same child id again, and the cleanup keys failed ids by kind in a Set.
        await dropCopiedDocumentMapping(childDocumentId)
        staleChildIds.push(childDocumentId)
        logger.warn('Dropping a fork placeholder planned for a connector-managed document', {
          requestId,
          sourceDocumentId: id,
          childDocumentId,
          childKnowledgeBaseId: kb.childId,
        })
      }
      return staleChildIds
    } catch (error) {
      rethrowForkCopyInterruption(error, control)
      logger.error(
        'Failed to reconcile fork placeholders planned for connector-managed documents',
        {
          requestId,
          sourceKnowledgeBaseId: kb.sourceId,
          childKnowledgeBaseId: kb.childId,
          error: getErrorMessage(error),
        }
      )
      return []
    }
  }
  /**
   * Report the connector-managed documents a copied KB leaves behind, since a fully
   * connector-synced base lands in the child with no documents at all. Strictly observability,
   * so it swallows its own failure: counting is not copying, and a transient error here must not
   * take down the KB the way a failed document does.
   */
  const logSkippedConnectorDocuments = async (kb: ForkContentKbEntry): Promise<void> => {
    try {
      const [row] = await db
        .select({ total: sql<number>`count(*)` })
        .from(document)
        .where(
          and(
            eq(document.knowledgeBaseId, kb.sourceId),
            isNotNull(document.connectorId),
            isNull(document.deletedAt),
            isNull(document.archivedAt)
          )
        )
      const skipped = Number(row?.total ?? 0)
      if (skipped === 0) return
      logger.info('Skipped connector-managed documents in a copied knowledge base', {
        requestId,
        sourceKnowledgeBaseId: kb.sourceId,
        childKnowledgeBaseId: kb.childId,
        skipped,
      })
    } catch (error) {
      rethrowForkCopyInterruption(error, control)
      logger.warn('Failed to count the documents a copied knowledge base skipped', {
        requestId,
        sourceKnowledgeBaseId: kb.sourceId,
        error: getErrorMessage(error),
      })
    }
  }

  for (const table of contentPlan.tables) {
    assertForkCopyActive(control)
    if (control?.progress?.completed.includes(`table:${table.childId}`)) {
      copiedResources++
      continue
    }
    try {
      const saved = control?.progress?.tables[table.childId]
      let copied = saved?.copied ?? 0
      let afterId: string | null = saved?.afterId ?? null
      // `order_key` is nullable, and spreading `...row` would inherit NULLs into a
      // brand-new tableId that the one-shot backfill script-migration never revisits
      // (it snapshots the pending set up front) — leaving rows the keyset pager has to
      // special-case forever. Mint keys for the unkeyed ones instead. They sort last in
      // the source (NULLS LAST, id tiebreak) and this loop pages by id, so consuming a
      // pre-generated run appended after the source's max key preserves visual order.
      const [{ maxKey = null } = {}] = await db
        .select({
          maxKey: sql<string | null>`max(${userTableRows.orderKey})`,
        })
        .from(userTableRows)
        .where(eq(userTableRows.tableId, table.sourceId))
      let lastMintedKey = saved?.lastOrderKey ?? maxKey
      for (;;) {
        assertForkCopyActive(control)
        const where: SQL<unknown> | undefined =
          afterId === null
            ? eq(userTableRows.tableId, table.sourceId)
            : and(eq(userTableRows.tableId, table.sourceId), gt(userTableRows.id, afterId))
        const rows = await db
          .select({
            row: userTableRows,
            provenance: userTableRowSecretProvenance,
            provenanceIsCurrent: sql<boolean>`COALESCE(${userTableRowSecretProvenance.contentUpdatedAt} = ${userTableRows.updatedAt}, false)`,
          })
          .from(userTableRows)
          .leftJoin(
            userTableRowSecretProvenance,
            eq(userTableRowSecretProvenance.rowId, userTableRows.id)
          )
          .where(where)
          .orderBy(asc(userTableRows.id))
          .limit(PROVENANCE_CONTENT_PAGE)
        if (rows.length === 0) break
        const provenanceWithinBudget = isForkProvenancePageWithinBudget(
          rows.flatMap(({ provenance }) => (provenance ? [provenance] : []))
        )
        const copiedRows = rows.map(({ row, provenance, provenanceIsCurrent }) => {
          const classification = provenanceWithinBudget
            ? classifyTableRowSecretProvenanceForCopy({
                secretProvenanceVersion: row.secretProvenanceVersion,
                provenanceIsCurrent,
                provenance,
              })
            : row.secretProvenanceVersion === null
              ? ({ mode: 'legacy' } as const)
              : ({ mode: 'tracked', status: 'unknown', entries: [] } as const)
          return {
            row: {
              ...row,
              id: deriveCopyIdentity('table_row', table.childId, row.id),
              tableId: table.childId,
              workspaceId: childWorkspaceId,
              orderKey: row.orderKey ?? (lastMintedKey = keyBetween(lastMintedKey, null)),
              secretProvenanceVersion:
                classification.mode === 'legacy' ? null : TABLE_ROW_SECRET_PROVENANCE_VERSION,
              // Repoint resource-chip URLs in cell data at the child copies (no-op when no maps).
              data: contentRefMaps ? remapTableRowResourceUrls(row.data, contentRefMaps) : row.data,
            },
            provenance: classification.mode === 'tracked' ? classification : undefined,
          }
        })
        await db.transaction(async (trx) => {
          assertForkCopyActive(control)
          await trx
            .insert(userTableRows)
            .values(copiedRows.map((copy) => copy.row))
            .onConflictDoNothing({ target: userTableRows.id })
          const provenanceRows = copiedRows.flatMap((copy) =>
            copy.provenance
              ? [
                  {
                    rowId: copy.row.id,
                    contentUpdatedAt: copy.row.updatedAt,
                    status: copy.provenance.status,
                    entries: [...copy.provenance.entries],
                    updatedAt: new Date(),
                  },
                ]
              : []
          )
          if (provenanceRows.length > 0) {
            await trx
              .insert(userTableRowSecretProvenance)
              .values(provenanceRows)
              .onConflictDoNothing({ target: userTableRowSecretProvenance.rowId })
          }
        })
        copied += rows.length
        afterId = rows[rows.length - 1].row.id
        if (control?.progress && control.checkpoint) {
          control.progress.tables[table.childId] = { afterId, copied, lastOrderKey: lastMintedKey }
          await control.checkpoint(control.progress)
        }
        if (rows.length < PROVENANCE_CONTENT_PAGE) break
      }
      await completeForkCopyResource(control, `table:${table.childId}`)
      copiedResources += 1
    } catch (error) {
      rethrowForkCopyInterruption(error, control)
      failedResources += 1
      failures.push({ kind: 'table', childId: table.childId })
      logger.warn('Failed to copy table rows during fork', {
        requestId,
        sourceTableId: table.sourceId,
        error: getErrorMessage(error),
      })
    }
  }

  for (const kb of contentPlan.knowledgeBases) {
    assertForkCopyActive(control)
    if (control?.progress?.completed.includes(`knowledge-base:${kb.childId}`)) {
      copiedResources++
      continue
    }
    try {
      await logSkippedConnectorDocuments(kb)
      for (const childDocumentId of await reconcileStalePlannedDocuments(kb)) {
        failedResources += 1
        failures.push({
          kind: 'knowledge-document',
          childId: childDocumentId,
          childKnowledgeBaseId: kb.childId,
        })
      }
      let afterDocId: string | null = null
      for (;;) {
        assertForkCopyActive(control)
        // Only copy LIVE documents - exclude soft-deleted and archived rows, matching
        // how the rest of the KB system treats them as gone (chunks/tags/search filter
        // both). A fork must not resurrect documents removed from the source base.
        //
        // Connector-managed documents are excluded too, because a copy could only ever be a
        // DETACHED snapshot: the child gets no connector (see `copyForkResourceContainers`), and
        // the sync engine keys every existing/tombstone/exclusion lookup off `connector_id`, so
        // the copy is invisible to it - never updated, reconciled, or purged. Attaching a
        // connector in the child then re-ingests every page as a NEW row on top of the snapshot,
        // stacking one dead generation per fork hop. Skipping them leaves the child's own
        // connector as the single owner of that content. A source document whose connector was
        // DELETED already has a null `connector_id` (the FK is ON DELETE SET NULL) and is static
        // content in the source too, so it still copies.
        const liveDocs = and(
          eq(document.knowledgeBaseId, kb.sourceId),
          isNull(document.connectorId),
          isNull(document.deletedAt),
          isNull(document.archivedAt)
        )
        const where: SQL<unknown> | undefined =
          afterDocId === null ? liveDocs : and(liveDocs, gt(document.id, afterDocId))
        const docs = await db
          .select()
          .from(document)
          .where(where)
          .orderBy(asc(document.id))
          .limit(CONTENT_PAGE)
        if (docs.length === 0) break
        const documentCopies = docs.map((source) => ({
          source,
          childDocumentId:
            kb.documentIdMap[source.id] ?? deriveCopyIdentity('document', kb.childId, source.id),
        }))
        const filledTargetDocumentIds = await getFilledTargetDocumentIds(
          documentCopies.map(({ childDocumentId }) => ({
            childDocumentId,
            childKnowledgeBaseId: kb.childId,
          }))
        )
        const documentsToCopy = documentCopies.filter(
          ({ childDocumentId }) => !filledTargetDocumentIds.has(childDocumentId)
        )
        /** Drain every worker before propagating interruptions or rolling back the knowledge base. */
        if (documentsToCopy.length > 0) {
          const resolvedBillingContext = await getBillingContext()
          const docErrors = await mapWithConcurrency(
            documentsToCopy,
            KB_DOCUMENT_COPY_CONCURRENCY,
            async ({ source, childDocumentId }): Promise<unknown> => {
              try {
                await copyKbDocument({
                  source,
                  control,
                  childDocumentId,
                  childKnowledgeBaseId: kb.childId,
                  childWorkspaceId,
                  userId,
                  billingContext: resolvedBillingContext,
                })
                return null
              } catch (error) {
                return error
              }
            }
          )
          for (const error of docErrors) rethrowForkCopyInterruption(error, control)
          const docError = docErrors.find((error) => error != null)
          if (docError) throw docError
        }
        const mappingContext = contentPlan.documentMappingContext
        if (mappingContext) {
          await db.transaction(async (tx) => {
            assertForkCopyActive(control)
            await persistCopiedResourceMappings({
              executor: tx,
              edgeChildWorkspaceId: mappingContext.edgeChildWorkspaceId,
              userId,
              sourceIsParent: mappingContext.sourceIsParent,
              entries: documentCopies.map(({ source, childDocumentId }) => ({
                resourceType: 'knowledge_document',
                parentResourceId: source.id,
                childResourceId: childDocumentId,
              })),
            })
            assertForkCopyActive(control)
          })
        }
        afterDocId = docs[docs.length - 1].id
        if (docs.length < CONTENT_PAGE) break
      }
      await completeForkCopyResource(control, `knowledge-base:${kb.childId}`)
      copiedResources += 1
    } catch (error) {
      rethrowForkCopyInterruption(error, control)
      try {
        await rollbackCopiedKbDocuments(kb.childId, childWorkspaceId, control)
      } catch (rollbackError) {
        rethrowForkCopyInterruption(rollbackError, control)
        logger.error('Failed to roll back copied KB storage accounting', {
          requestId,
          childKnowledgeBaseId: kb.childId,
          error: getErrorMessage(rollbackError),
        })
        throw new Error(
          `Copied knowledge base ${kb.childId} failed and its storage rollback also failed: ${getErrorMessage(rollbackError)}`,
          { cause: rollbackError }
        )
      }
      if (contentPlan.documentMappingContext) {
        try {
          await deleteFailedKnowledgeBaseDocumentMappings(
            kb.childId,
            contentPlan.documentMappingContext,
            control
          )
        } catch (mappingCleanupError) {
          rethrowForkCopyInterruption(mappingCleanupError, control)
          logger.error('Failed to clean mappings for a failed copied KB', {
            requestId,
            childKnowledgeBaseId: kb.childId,
            error: getErrorMessage(mappingCleanupError),
          })
        }
      }
      failedResources += 1
      failures.push({
        kind: 'knowledge-base',
        childId: kb.childId,
        documentChildIds: Object.values(kb.documentIdMap),
      })
      logger.warn('Failed to copy knowledge base content during fork', {
        requestId,
        sourceKnowledgeBaseId: kb.sourceId,
        error: getErrorMessage(error),
      })
    }
  }

  // Fill the documents copied into an already-existing target KB (sync-only U-docs path). The
  // placeholder rows were inserted in the promote tx; here we re-key each blob and copy its
  // embeddings into the existing KB. A per-document failure is only reported here: the cleanup
  // drops just that placeholder (its embeddings cascade) with its mapping, and clears its
  // `document-selector` references - the existing KB and its own documents are never touched.
  for (const docEntry of contentPlan.documents) {
    assertForkCopyActive(control)
    if (control?.progress?.completed.includes(`document:${docEntry.childDocId}`)) {
      copiedResources++
      continue
    }
    try {
      const filled = await isFilledTargetDocument({
        childDocumentId: docEntry.childDocId,
        childKnowledgeBaseId: docEntry.childKnowledgeBaseId,
      })
      if (filled) {
        await completeForkCopyResource(control, `document:${docEntry.childDocId}`)
        copiedResources += 1
        continue
      }
      const [source] = await db
        .select()
        .from(document)
        .where(
          and(
            eq(document.id, docEntry.sourceDocId),
            // A queued payload is re-scoped too: one planned before a deploy may name any document.
            exists(
              db
                .select({ id: knowledgeBase.id })
                .from(knowledgeBase)
                .where(
                  and(
                    eq(knowledgeBase.id, document.knowledgeBaseId),
                    eq(knowledgeBase.workspaceId, contentPlan.sourceWorkspaceId)
                  )
                )
            ),
            isNull(document.deletedAt),
            isNull(document.archivedAt)
          )
        )
        .limit(1)
      if (!source) {
        throw new Error(`Source document ${docEntry.sourceDocId} is missing`)
      }
      if (source.connectorId) {
        // Only reachable from a payload planned before connector-managed documents were excluded
        // (a rolling deploy). Fail the entry instead of filling it: the per-document cleanup
        // below drops the archived placeholder and clears its references, which is the outcome
        // the planner would now produce anyway.
        throw new Error(
          `Source document ${docEntry.sourceDocId} is connector-managed and is not copied across a fork edge`
        )
      }
      const resolvedBillingContext = await getBillingContext()
      await copyKbDocument({
        source,
        control,
        childDocumentId: docEntry.childDocId,
        childKnowledgeBaseId: docEntry.childKnowledgeBaseId,
        childWorkspaceId,
        userId,
        billingContext: resolvedBillingContext,
      })
      await completeForkCopyResource(control, `document:${docEntry.childDocId}`)
      copiedResources += 1
    } catch (error) {
      rethrowForkCopyInterruption(error, control)
      // Two syncs can copy one document. A failed check counts as a failed copy: the cleanup
      // checks again before it removes anything.
      const finished = await isFinishedDocumentCopy(db, {
        childDocumentId: docEntry.childDocId,
        childKnowledgeBaseId: docEntry.childKnowledgeBaseId,
      }).catch(() => false)
      if (finished) {
        logger.warn('Failed to copy a document that another sync has copied', {
          requestId,
          sourceDocumentId: docEntry.sourceDocId,
          error: getErrorMessage(error),
        })
        await completeForkCopyResource(control, `document:${docEntry.childDocId}`)
        copiedResources += 1
        continue
      }
      failedResources += 1
      failures.push({
        kind: 'knowledge-document',
        childId: docEntry.childDocId,
        childKnowledgeBaseId: docEntry.childKnowledgeBaseId,
      })
      logger.warn('Failed to copy document into mapped KB during sync', {
        requestId,
        sourceDocumentId: docEntry.sourceDocId,
        error: getErrorMessage(error),
      })
    }
  }

  // Rewrite copied skill bodies out of the locked fork tx (the rows were inserted with the source
  // body via an in-DB copy). RE-READ each child body keyset-paginated - it is never carried in the
  // job payload - remap its `sim:` links + embedded file URLs to the child resources, and write it
  // back. An in-content link fixup: a per-skill failure degrades to a broken link and is never
  // counted as a failed resource (unmapped targets are left as graceful broken links).
  if (contentRefMaps && contentPlan.skills.length > 0) {
    const childSkillIds = contentPlan.skills.map((entry) => entry.childId)
    let afterId: string | null = null
    for (;;) {
      assertForkCopyActive(control)
      const where: SQL<unknown> | undefined =
        afterId === null
          ? inArray(skill.id, childSkillIds)
          : and(inArray(skill.id, childSkillIds), gt(skill.id, afterId))
      const rows = await db
        .select({ id: skill.id, content: skill.content })
        .from(skill)
        .where(where)
        .orderBy(asc(skill.id))
        .limit(CONTENT_PAGE)
      if (rows.length === 0) break
      // Bounded fan-out: the mapper never rejects (it captures its own error), so mapWithConcurrency
      // settles the whole page. A rewrite is a best-effort link fixup, so a per-skill failure is
      // logged and the body keeps its source links rather than failing a resource.
      await mapWithConcurrency(rows, SKILL_REWRITE_CONCURRENCY, async (row): Promise<void> => {
        try {
          assertForkCopyActive(control)
          if (control?.progress?.completed.includes(`skill:${row.id}`)) return
          const rewritten = rewriteForkContentRefs(row.content, contentRefMaps)
          if (rewritten !== row.content) {
            await db.update(skill).set({ content: rewritten }).where(eq(skill.id, row.id))
          }
          await completeForkCopyResource(control, `skill:${row.id}`)
        } catch (error) {
          rethrowForkCopyInterruption(error, control)
          logger.warn('Failed to rewrite copied skill content; keeping source links', {
            requestId,
            childSkillId: row.id,
            error: getErrorMessage(error),
          })
        }
      })
      afterId = rows[rows.length - 1].id
      if (rows.length < CONTENT_PAGE) break
    }
  }

  return { copied: copiedResources, failed: failedResources, failures }
}

/**
 * Whether the document is a finished copy rather than the unfilled placeholder of one: active, or
 * archived since by the unused document review or with its knowledge base, whose deletion stamps
 * both rows with one time. Filling it again would restore it and charge it twice.
 */
function finishedCopyCondition(): SQL {
  const byReview = db
    .select({ documentId: documentReview.documentId })
    .from(documentReview)
    .where(and(eq(documentReview.documentId, document.id), isNotNull(documentReview.archivedAt)))
  const withKnowledgeBase = db
    .select({ id: knowledgeBase.id })
    .from(knowledgeBase)
    .where(
      and(
        eq(knowledgeBase.id, document.knowledgeBaseId),
        eq(knowledgeBase.deletedAt, document.archivedAt)
      )
    )
  return sql`(${isNull(document.deletedAt)} AND (${isNull(document.archivedAt)} OR ${exists(byReview)} OR ${exists(withKnowledgeBase)}))`
}

/** Whether the target holds a finished copy, which is in the expected base with its own storage. */
async function isFinishedDocumentCopy(
  executor: DbOrTx,
  { childDocumentId, childKnowledgeBaseId }: TargetDocumentExpectation
): Promise<boolean> {
  const [finished] = await executor
    .select({ storageKey: document.storageKey })
    .from(document)
    .where(
      and(
        eq(document.id, childDocumentId),
        eq(document.knowledgeBaseId, childKnowledgeBaseId),
        finishedCopyCondition()
      )
    )
    .limit(1)
  if (!finished) return false
  return (
    finished.storageKey === null || isKbDocumentStorageKey(finished.storageKey, childDocumentId)
  )
}

/**
 * Remove the placeholder of a failed document copy together with its mapping, unless another copy
 * has finished the document. One statement decides and deletes, so a copy finishing at the same time
 * is either kept or finds its placeholder gone and fails. The knowledge base is locked first, as
 * finishing a copy and deleting the base do. Returns false when a finished copy stays.
 */
export async function discardUnfinishedDocumentCopy(
  target: TargetDocumentExpectation,
  mappingContext: ForkDocumentMappingContext | undefined
): Promise<boolean> {
  const { childDocumentId, childKnowledgeBaseId } = target
  return db.transaction(async (tx) => {
    await tx
      .select({ id: knowledgeBase.id })
      .from(knowledgeBase)
      .where(eq(knowledgeBase.id, childKnowledgeBaseId))
      .for('no key update')
    await tx
      .delete(document)
      .where(
        and(
          eq(document.id, childDocumentId),
          eq(document.knowledgeBaseId, childKnowledgeBaseId),
          not(finishedCopyCondition())
        )
      )
    if (await isFinishedDocumentCopy(tx, target)) return false
    if (mappingContext) {
      await deleteCopiedResourceMappingsByTargets({
        executor: tx,
        edgeChildWorkspaceId: mappingContext.edgeChildWorkspaceId,
        sourceIsParent: mappingContext.sourceIsParent,
        targets: [{ resourceType: 'knowledge_document', resourceId: childDocumentId }],
      })
    }
    return true
  })
}

/** The targets whose copy is finished: active ones, and those a review archived since. */
async function getFilledTargetDocumentIds(
  expectations: TargetDocumentExpectation[]
): Promise<Set<string>> {
  if (expectations.length === 0) return new Set()
  const expectedById = new Map(expectations.map((expected) => [expected.childDocumentId, expected]))
  const existing = await db
    .select({
      id: document.id,
      knowledgeBaseId: document.knowledgeBaseId,
      storageKey: document.storageKey,
      archivedAt: document.archivedAt,
      deletedAt: document.deletedAt,
      reviewArchivedAt: documentReview.archivedAt,
    })
    .from(document)
    .leftJoin(documentReview, eq(documentReview.documentId, document.id))
    .where(
      inArray(
        document.id,
        expectations.map(({ childDocumentId }) => childDocumentId)
      )
    )
    .limit(expectations.length)
  const filledIds = new Set<string>()
  for (const row of existing) {
    const expected = expectedById.get(row.id)
    if (!expected) throw new Error(`Copied document ${row.id} was not requested`)
    const state = validateTargetDocumentState(row, expected)
    if (state === 'active' || row.reviewArchivedAt) filledIds.add(row.id)
  }
  return filledIds
}

async function isFilledTargetDocument(expectation: TargetDocumentExpectation): Promise<boolean> {
  return (await getFilledTargetDocumentIds([expectation])).has(expectation.childDocumentId)
}

/**
 * Ensure embeddings have an FK target before external copy. The placeholder is
 * deliberately non-billable (`archivedAt`, null storage key, zero bytes) and only
 * {@link finalizeKbDocument} can activate it in the accounting transaction.
 */
async function ensureKbDocumentPlaceholder(
  source: typeof document.$inferSelect,
  childDocumentId: string,
  childKnowledgeBaseId: string,
  userId: string
): Promise<void> {
  await db
    .insert(document)
    .values({
      ...source,
      id: childDocumentId,
      knowledgeBaseId: childKnowledgeBaseId,
      connectorId: null,
      storageKey: null,
      fileUrl: '',
      fileSize: 0,
      archivedAt: new Date(),
      deletedAt: null,
      uploadedBy: userId,
      acl: [WORKSPACE_ACCESS_TOKEN],
    })
    .onConflictDoNothing({ target: document.id })
}

/**
 * Activate one copied document and increment the target workspace plus payer as
 * one transaction. The archived-placeholder predicate is the replay guard: only
 * the transaction that activates it receives a row from `RETURNING` and charges.
 */
async function finalizeKbDocument(params: {
  control?: ForkCopyControl
  childDocumentId: string
  childKnowledgeBaseId: string
  billingContext: StorageBillingContext
  bytes: number
  values: Partial<typeof document.$inferInsert>
  fileOwnership?: KnowledgeBaseFileOwnership
  secretProvenance?: DurableSecretProvenance
  provenanceSource?: KnowledgeDocumentSourceValue
}): Promise<string | null> {
  const {
    childDocumentId,
    childKnowledgeBaseId,
    billingContext,
    bytes,
    values,
    fileOwnership,
    secretProvenance,
    provenanceSource,
  } = params
  return db.transaction(async (tx) => {
    const [lockedKnowledgeBase] = await tx
      .select({
        workspaceId: knowledgeBase.workspaceId,
        isSearchIndex: knowledgeBase.isSearchIndex,
      })
      .from(knowledgeBase)
      .where(eq(knowledgeBase.id, childKnowledgeBaseId))
      .for('update')
    assertForkCopyActive(params.control)
    if (!lockedKnowledgeBase) {
      throw new Error(`Copied document knowledge base ${childKnowledgeBaseId} is missing`)
    }
    if (!requiresConnectorIndexing(lockedKnowledgeBase.isSearchIndex)) {
      throw new Error('Retired Search documents cannot be activated by a workspace copy')
    }
    if (lockedKnowledgeBase.workspaceId !== billingContext.workspaceId) {
      throw new Error(
        `Copied document knowledge base ${childKnowledgeBaseId} moved from workspace ${billingContext.workspaceId}; refusing stale storage charge`
      )
    }
    if (fileOwnership && fileOwnership.workspaceId !== lockedKnowledgeBase.workspaceId) {
      throw new Error(
        `Copied document ${childDocumentId} ownership does not match its knowledge base workspace`
      )
    }

    const [activated] = await tx
      .update(document)
      .set(values)
      .where(
        and(
          eq(document.id, childDocumentId),
          eq(document.knowledgeBaseId, childKnowledgeBaseId),
          isNull(document.deletedAt),
          not(finishedCopyCondition())
        )
      )
      .returning({ id: document.id })

    if (!activated) {
      const [filled] = await tx
        .select({
          id: document.id,
          knowledgeBaseId: document.knowledgeBaseId,
          storageKey: document.storageKey,
          filename: document.filename,
          mimeType: document.mimeType,
          fileSize: document.fileSize,
          uploadedBy: document.uploadedBy,
        })
        .from(document)
        .where(and(eq(document.id, childDocumentId), finishedCopyCondition()))
        .limit(1)
      if (!filled) throw new Error(`Copied document placeholder ${childDocumentId} is missing`)
      if (filled.knowledgeBaseId !== childKnowledgeBaseId) {
        throw new Error(`Copied document ${childDocumentId} has conflicting active storage`)
      }
      if (fileOwnership) {
        const filledStorageKey = filled.storageKey
        if (!filledStorageKey || !isKbDocumentStorageKey(filledStorageKey, childDocumentId)) {
          throw new Error(`Copied document ${childDocumentId} has conflicting active storage`)
        }
        await recordKnowledgeBaseFileOwnership(
          {
            key: filledStorageKey,
            userId: filled.uploadedBy ?? fileOwnership.userId,
            workspaceId: fileOwnership.workspaceId,
            originalName: filled.filename,
            contentType: filled.mimeType,
            size: filled.fileSize,
          },
          tx
        )
      }
      assertForkCopyActive(params.control)
      return filled.storageKey
    }

    if (fileOwnership) {
      await recordKnowledgeBaseFileOwnership(fileOwnership, tx)
    }

    if (secretProvenance && provenanceSource) {
      await replaceKnowledgeDocumentSecretProvenanceInTx(
        tx,
        childDocumentId,
        provenanceSource,
        secretProvenance
      )
    }

    await incrementStorageUsageForBillingContextInTx(tx, billingContext, bytes)
    assertForkCopyActive(params.control)
    return fileOwnership?.key ?? null
  })
}

/**
 * Copy one full-KB document without external I/O in a transaction. Embeddings and
 * the blob are replay-safe via deterministic identities; activation is the final
 * step, so a failed copy leaves only a non-billable archived placeholder.
 */
async function copyKbDocument(params: {
  control?: ForkCopyControl
  source: typeof document.$inferSelect
  childDocumentId: string
  childKnowledgeBaseId: string
  childWorkspaceId: string
  userId: string
  billingContext: StorageBillingContext
}): Promise<void> {
  const {
    source,
    childDocumentId,
    childKnowledgeBaseId,
    childWorkspaceId,
    userId,
    billingContext,
  } = params
  assertForkCopyActive(params.control)
  const bases = await db
    .select({ id: knowledgeBase.id, isSearchIndex: knowledgeBase.isSearchIndex })
    .from(knowledgeBase)
    .where(
      and(
        inArray(knowledgeBase.id, [source.knowledgeBaseId, childKnowledgeBaseId]),
        isNull(knowledgeBase.deletedAt)
      )
    )
  const basesById = new Map(bases.map((base) => [base.id, base]))
  if (
    [source.knowledgeBaseId, childKnowledgeBaseId].some((id) => {
      const base = basesById.get(id)
      return !base || !requiresConnectorIndexing(base.isSearchIndex)
    })
  ) {
    throw new Error('Workspace copies require active ordinary knowledge bases')
  }
  const sourceSecretContext = await loadKnowledgeDocumentDurableSecretProvenance(source.id)
  const sourceSnapshotHash = hashDurableSecretProvenanceValue(
    createKnowledgeDocumentSourceValue(source)
  )
  const provenanceSnapshotHash = hashDurableSecretProvenanceValue(sourceSecretContext.source)
  if (!sourceSnapshotHash || sourceSnapshotHash !== provenanceSnapshotHash) {
    throw new Error(`Knowledge document ${source.id} changed while preparing its fork copy`)
  }
  const sourceRevision = sha256Hex(
    JSON.stringify({
      sourceSnapshotHash,
      storageKey: source.storageKey,
      fileSize: source.fileSize,
      chunkCount: source.chunkCount,
      processingStatus: source.processingStatus,
      processingQueueToken: source.processingQueueToken,
      processingStartedAt: source.processingStartedAt,
      processingCompletedAt: source.processingCompletedAt,
    })
  )
  const afterEmbeddingId = await bindForkCopyEmbeddings(
    params.control,
    childDocumentId,
    childKnowledgeBaseId,
    sourceRevision
  )
  await ensureKbDocumentPlaceholder(source, childDocumentId, childKnowledgeBaseId, userId)

  assertForkCopyActive(params.control)
  const blob = await copyKbDocumentBlob(
    source,
    childWorkspaceId,
    userId,
    childDocumentId,
    params.control
  )
  assertForkCopyActive(params.control)
  await copyDocumentEmbeddings(
    source.id,
    childDocumentId,
    childKnowledgeBaseId,
    afterEmbeddingId,
    params.control
  )
  const copiedValues = {
    ...omit(source, ['id', 'knowledgeBaseId']),
    knowledgeBaseId: childKnowledgeBaseId,
    connectorId: null,
    storageKey: blob?.storageKey ?? null,
    fileUrl: blob?.fileUrl ?? source.fileUrl,
    archivedAt: null,
    deletedAt: null,
    uploadedBy: userId,
    secretProvenanceVersion: sourceSecretContext.tracked ? 1 : null,
    /** A copy has no connector and therefore no source-derived access; it is a workspace document. */
    acl: [WORKSPACE_ACCESS_TOKEN],
  }
  const copiedSource = createKnowledgeDocumentSourceValue(copiedValues)
  assertForkCopyActive(params.control)
  const finalizedStorageKey = await finalizeKbDocument({
    control: params.control,
    childDocumentId,
    childKnowledgeBaseId,
    billingContext,
    bytes: blob ? source.fileSize : 0,
    values: copiedValues,
    ...(blob
      ? {
          fileOwnership: {
            key: blob.storageKey,
            userId,
            workspaceId: childWorkspaceId,
            originalName: source.filename,
            contentType: source.mimeType,
            size: source.fileSize,
          },
        }
      : {}),
    ...(sourceSecretContext.tracked
      ? {
          secretProvenance: rebindKnowledgeDocumentSecretProvenance(
            sourceSecretContext.provenance,
            sourceSecretContext.source,
            copiedSource
          ),
          provenanceSource: copiedSource,
        }
      : {}),
  })
  if (blob && finalizedStorageKey !== blob.storageKey) {
    assertForkCopyActive(params.control)
    try {
      await deleteFile({ key: blob.storageKey, context: 'knowledge-base' })
    } catch (error) {
      logger.warn(`Failed to remove an unreferenced losing fork document blob`, {
        childDocumentId,
        storageKey: blob.storageKey,
        error: getErrorMessage(error),
      })
    }
  }
}

/**
 * Reverse any documents already activated for a KB when a later document fails,
 * preserving the existing all-or-nothing KB failure semantics without a long
 * parent transaction. Accounting reversal and archival are limited to reserved
 * deterministic fork identities rather than every document in the target KB.
 */
async function rollbackCopiedKbDocuments(
  childKnowledgeBaseId: string,
  childWorkspaceId: string,
  control?: ForkCopyControl
): Promise<void> {
  const billingContext = await resolveStorageBillingContext(childWorkspaceId)
  await db.transaction(async (tx) => {
    const [lockedKnowledgeBase] = await tx
      .select({ workspaceId: knowledgeBase.workspaceId })
      .from(knowledgeBase)
      .where(eq(knowledgeBase.id, childKnowledgeBaseId))
      .for('update')
    assertForkCopyActive(control)
    if (!lockedKnowledgeBase || lockedKnowledgeBase.workspaceId !== childWorkspaceId) {
      throw new Error(
        `Copied knowledge base ${childKnowledgeBaseId} moved from workspace ${childWorkspaceId}; refusing stale storage rollback`
      )
    }

    const [usage] = await tx
      .select({ total: sql<string>`coalesce(sum(${document.fileSize}), 0)` })
      .from(document)
      .where(
        and(
          eq(document.knowledgeBaseId, childKnowledgeBaseId),
          sql`${document.id} ~ ${FORK_DOCUMENT_ID_PATTERN}`,
          isNull(document.deletedAt),
          isNull(document.archivedAt),
          isNotNull(document.storageKey)
        )
      )
    const bytes = Number(usage?.total ?? 0)
    assertForkCopyActive(control)
    await decrementStorageUsageForBillingContextInTx(tx, billingContext, bytes)
    await tx
      .update(workspaceFiles)
      .set({ deletedAt: new Date() })
      .where(
        and(
          eq(workspaceFiles.workspaceId, childWorkspaceId),
          eq(workspaceFiles.context, 'knowledge-base'),
          isNull(workspaceFiles.deletedAt),
          exists(
            tx
              .select({ id: document.id })
              .from(document)
              .where(
                and(
                  eq(document.knowledgeBaseId, childKnowledgeBaseId),
                  sql`${document.id} ~ ${FORK_DOCUMENT_ID_PATTERN}`,
                  isNull(document.deletedAt),
                  isNull(document.archivedAt),
                  eq(document.storageKey, workspaceFiles.key),
                  or(
                    eq(workspaceFiles.key, sql<string>`'kb/fork-' || ${document.id}`),
                    sql`${workspaceFiles.key} ~ ('^kb/fork-' || ${document.id} || '-[0-9a-f]{64}$')`
                  )
                )
              )
          )
        )
      )
    await tx
      .update(document)
      .set({ archivedAt: new Date() })
      .where(
        and(
          eq(document.knowledgeBaseId, childKnowledgeBaseId),
          sql`${document.id} ~ ${FORK_DOCUMENT_ID_PATTERN}`,
          isNull(document.deletedAt),
          isNull(document.archivedAt)
        )
      )
    assertForkCopyActive(control)
  })
}

/**
 * Remove the identity rows completed for earlier pages of a KB whose later page failed. Target
 * document ids are keyset-paged from the failed KB, so cleanup never retains the whole KB in app
 * memory. The target side is selected from the same serialized edge orientation used to write the
 * mappings.
 */
async function deleteFailedKnowledgeBaseDocumentMappings(
  childKnowledgeBaseId: string,
  mappingContext: ForkDocumentMappingContext,
  control?: ForkCopyControl
): Promise<void> {
  let afterId: string | null = null
  for (;;) {
    assertForkCopyActive(control)
    const rows = await db
      .select({ id: document.id })
      .from(document)
      .where(
        afterId == null
          ? and(
              eq(document.knowledgeBaseId, childKnowledgeBaseId),
              sql`${document.id} ~ ${FORK_DOCUMENT_ID_PATTERN}`
            )
          : and(
              eq(document.knowledgeBaseId, childKnowledgeBaseId),
              sql`${document.id} ~ ${FORK_DOCUMENT_ID_PATTERN}`,
              gt(document.id, afterId)
            )
      )
      .orderBy(asc(document.id))
      .limit(CONTENT_PAGE)
    if (rows.length === 0) break
    assertForkCopyActive(control)
    await deleteCopiedResourceMappingsByTargets({
      executor: db,
      edgeChildWorkspaceId: mappingContext.edgeChildWorkspaceId,
      sourceIsParent: mappingContext.sourceIsParent,
      targets: rows.map(({ id }) => ({
        resourceType: 'knowledge_document' as const,
        resourceId: id,
      })),
    })
    if (rows.length < CONTENT_PAGE) break
    afterId = rows[rows.length - 1].id
  }
}

async function copyDocumentEmbeddings(
  sourceDocumentId: string,
  childDocumentId: string,
  childKnowledgeBaseId: string,
  afterEmbeddingId: string | null,
  control?: ForkCopyControl
): Promise<void> {
  let afterId = afterEmbeddingId
  for (;;) {
    assertForkCopyActive(control)
    const where: SQL<unknown> | undefined =
      afterId === null
        ? eq(embedding.documentId, sourceDocumentId)
        : and(eq(embedding.documentId, sourceDocumentId), gt(embedding.id, afterId))
    const rows = await db
      .select()
      .from(embedding)
      .where(where)
      .orderBy(asc(embedding.id))
      .limit(PROVENANCE_CONTENT_PAGE)
    if (rows.length === 0) break
    const sourceSidecars = await db
      .select()
      .from(embeddingSecretProvenance)
      .where(
        inArray(
          embeddingSecretProvenance.embeddingId,
          rows.map((row) => row.id)
        )
      )
    const sourceSidecarById = new Map(
      sourceSidecars.map((sidecar) => [sidecar.embeddingId, sidecar])
    )
    const provenanceWithinBudget = isForkProvenancePageWithinBudget(sourceSidecars)
    const targetRows = rows.map((row) => ({
      ...row,
      id: deriveCopyIdentity('embedding', childDocumentId, row.id),
      documentId: childDocumentId,
      knowledgeBaseId: childKnowledgeBaseId,
    }))
    assertForkCopyActive(control)
    await db.insert(embedding).values(targetRows).onConflictDoNothing({ target: embedding.id })
    const targetSidecars = rows.flatMap((row, index) => {
      if (row.secretProvenanceVersion !== 1) return []
      const sidecar = sourceSidecarById.get(row.id)
      const provenance = provenanceWithinBudget
        ? readBoundKnowledgeEmbeddingSecretProvenance({
            secretProvenanceVersion: row.secretProvenanceVersion,
            content: row.content,
            chunkHash: row.chunkHash,
            provenanceContentHash: sidecar?.contentHash ?? null,
            status: sidecar?.status ?? null,
            entries: sidecar?.entries,
          })
        : { status: 'unknown' as const }
      return [
        {
          embeddingId: targetRows[index].id,
          contentHash: targetRows[index].chunkHash,
          status: provenance.status,
          entries: provenance.status === 'exact' ? [...provenance.entries] : [],
          updatedAt: new Date(),
        },
      ]
    })
    if (targetSidecars.length > 0) {
      await db
        .insert(embeddingSecretProvenance)
        .values(targetSidecars)
        .onConflictDoNothing({ target: embeddingSecretProvenance.embeddingId })
    }
    afterId = rows[rows.length - 1].id
    if (control?.progress && control.checkpoint) {
      control.progress.embeddings[childDocumentId].afterId = afterId
      await control.checkpoint(control.progress)
    }
    if (rows.length < PROVENANCE_CONTENT_PAGE) break
  }
}

/**
 * Duplicate a KB document's stored blob to a fresh child-scoped KB storage key so the copied
 * document never points at the source's object. The child key is written with a `file_metadata`
 * ownership binding owned by the CHILD workspace (mirroring the canonical KB upload), so
 * `verifyKBFileAccess` grants a child-workspace member - without it the copied object is
 * download-denied (no binding = deny). Returns the new `storageKey` + serve `fileUrl`, or null
 * when there is no internal blob to copy (external/`data:` docs have a null `storageKey`) or the
 * copy fails. A stored source blob is required to copy successfully; callers keep the target
 * placeholder archived and report the existing resource failure. The content digest in the key
 * makes reuse safe for identical retries and prevents a later source snapshot from adopting or
 * overwriting bytes left by an earlier failed attempt. Ownership is recorded before storage I/O,
 * matching the presigned-upload lifecycle: successful finalization reuses the immutable binding,
 * while the existing orphan-binding sweep eventually reclaims an abandoned object or reservation.
 */
async function copyKbDocumentBlob(
  doc: { storageKey: string | null; filename: string; mimeType: string; fileSize: number },
  childWorkspaceId: string,
  userId: string,
  childDocumentId: string,
  control?: ForkCopyControl
): Promise<{ storageKey: string; fileUrl: string } | null> {
  if (!doc.storageKey) return null
  const buffer = await downloadFile({
    key: doc.storageKey,
    context: 'knowledge-base',
    maxBytes: MAX_FILE_SIZE,
  })
  assertForkCopyActive(control)
  const targetKey = deriveKbDocumentStorageKey(childDocumentId, sha256Hex(buffer))
  await recordKnowledgeBaseFileOwnership({
    key: targetKey,
    userId,
    workspaceId: childWorkspaceId,
    originalName: doc.filename,
    contentType: doc.mimeType,
    size: doc.fileSize,
  })
  const existing = await headObject(targetKey, 'knowledge-base')
  assertForkCopyActive(control)
  if (!existing) {
    await uploadFile({
      file: buffer,
      fileName: doc.filename,
      contentType: doc.mimeType,
      context: 'knowledge-base',
      customKey: targetKey,
      preserveKey: true,
      persistMetadata: false,
      metadata: {
        userId,
        workspaceId: childWorkspaceId,
        originalName: doc.filename,
      },
    })
  }
  return { storageKey: targetKey, fileUrl: `/api/files/serve/${encodeURIComponent(targetKey)}` }
}
