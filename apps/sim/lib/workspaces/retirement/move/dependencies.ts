import { customBlock, document, knowledgeBase, workflow, workspaceFiles } from '@sim/db/schema'
import { chunkArray } from '@sim/utils/helpers'
import { compareStrings } from '@sim/utils/string'
import type { PortableResourceKind } from '@sim/workflow-types/resources'
import type { BlockState } from '@sim/workflow-types/workflow'
import { and, eq, isNull, or, type SQL, sql } from 'drizzle-orm'
import type { AnyPgColumn } from 'drizzle-orm/pg-core'
import type {
  RetiredItemBlocker,
  RetiredItemDependencyKind,
} from '@/lib/api/contracts/v2/retired-workspaces'
import { textArrayLiteral } from '@/lib/db/arrays'
import type { DbTransaction } from '@/lib/db/types'
import { buildWorkflowReferenceManifest } from '@/lib/workflows/references/manifest'
import {
  createCanonicalModeGates,
  type ForkRemapKind,
} from '@/lib/workflows/references/remap-references'
import { getWorkspaceEnvKeys, loadForkResourceLabels } from '@/lib/workflows/references/resources'
import { buildSubBlockValues } from '@/lib/workflows/subblocks/visibility'
import { fileOwnerCondition } from '@/lib/workspace-files/ownership-query'
import { getBlock } from '@/blocks/registry'

export type MissingDependency = RetiredItemBlocker['missing'][number]

/** The ids a workflow names, by the kind of resource each would be. */
export type WorkflowReferences = Map<PortableResourceKind, Set<string>>

/** The kinds a hand-typed id can name: every resource addressed by its id alone. */
const TYPED_ID_KINDS = [
  'workflow',
  'table',
  'knowledge-base',
  'knowledge-document',
  'file',
  'credential',
  'mcp-server',
  'custom-tool',
  'skill',
  'sandbox',
] as const satisfies readonly PortableResourceKind[]

/** Ids are opaque tokens: no spaces, and no longer than any column that holds one. */
const TYPED_ID_PATTERN = /^[^\s{}<>]{6,255}$/

/** Distinct typed tokens one request may check; a workflow with more is refused as too large. */
const MAX_TYPED_TOKENS = 20_000

/** Kinds this module resolves against the source with the fork label lookup. */
const LABELLED_KINDS = {
  table: 'table',
  'knowledge-base': 'knowledge_base',
  credential: 'credential',
  'mcp-server': 'mcp_server',
  'custom-tool': 'custom_tool',
  skill: 'skill',
  sandbox: 'sandbox',
  'file-folder': 'folder',
} as const satisfies Partial<Record<ForkRemapKind, RetiredItemDependencyKind>>

/**
 * Every resource the blocks name: what the reference manifest finds in the fields that hold one,
 * and, for the ids someone typed by hand into another field the block runs, every string value,
 * list item or comma-separated part that could be an id. A typed token only counts once it matches a live
 * resource of the source, as a delete's in-use check matches them. `null` when the blocks hold
 * more distinct tokens than {@link MAX_TYPED_TOKENS}.
 */
export function collectWorkflowReferences(
  graphs: readonly Record<string, BlockState>[]
): WorkflowReferences | null {
  const references: WorkflowReferences = new Map()
  const add = (kind: PortableResourceKind, id: string) => {
    const ids = references.get(kind) ?? new Set<string>()
    ids.add(id)
    references.set(kind, ids)
  }
  const tokens = new Set<string>()
  const visit = (value: unknown, depth: number): void => {
    if (depth > 64) return
    if (typeof value === 'string') {
      const text = value.trim()
      if ((text.startsWith('[') || text.startsWith('{')) && text.length < 1_000_000) {
        try {
          visit(JSON.parse(text), depth + 1)
          return
        } catch {}
      }
      for (const part of text.split(',')) {
        const token = part.trim()
        if (TYPED_ID_PATTERN.test(token)) tokens.add(token)
      }
      return
    }
    if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1)
      return
    }
    if (value && typeof value === 'object') {
      for (const item of Object.values(value)) visit(item, depth + 1)
    }
  }
  for (const blocks of graphs) {
    for (const reference of buildWorkflowReferenceManifest(blocks).references) {
      add(reference.kind, reference.sourceId)
    }
    for (const block of Object.values(blocks)) {
      /** A field the block does not run (the idle half of a basic/advanced pair, or hidden). */
      const gates = createCanonicalModeGates(
        getBlock(block.type)?.subBlocks,
        buildSubBlockValues(block.subBlocks ?? {}),
        block.data?.canonicalModes,
        block.triggerMode === true
      )
      for (const [key, subBlock] of Object.entries(block.subBlocks ?? {})) {
        if (gates.isDormantMember(key) || gates.isConditionHidden(key)) continue
        visit(subBlock?.value, 0)
      }
    }
  }
  if (tokens.size > MAX_TYPED_TOKENS) return null
  for (const token of tokens) for (const kind of TYPED_ID_KINDS) add(kind, token)
  return references
}

/** What the request moves, by kind, so a dependency moving with it is satisfied. */
export interface MovingItems {
  workflow: ReadonlySet<string>
  table: ReadonlySet<string>
  knowledge_base: ReadonlySet<string>
  file: ReadonlySet<string>
}

interface DependencyScope {
  organizationId: string
  sourceWorkspaceId: string
  targetWorkspaceId: string
}

/** A resource the source holds, keyed by how a reference names it. */
type Resolved = Map<
  string,
  MissingDependency & { movingId?: string; movingKind?: keyof MovingItems }
>

/**
 * Ids per statement of the shared label lookup, which binds each id: a request can name more ids
 * than Postgres takes parameters.
 */
const LABEL_LOOKUP_CHUNK = 10_000

/** `column` among `ids`, bound as one array parameter however many there are. */
function anyOf(column: AnyPgColumn, ids: readonly string[]): SQL {
  return sql`${column} = ANY(${textArrayLiteral(ids)})`
}

function idsOf(references: readonly WorkflowReferences[], kind: PortableResourceKind): string[] {
  return [...new Set(references.flatMap((refs) => [...(refs.get(kind) ?? [])]))]
}

/**
 * The dependencies each item leaves behind, by item id: resources of the source workspace that the
 * item names and that neither move with it nor exist where it is going. A reference that names
 * nothing live in the source is already broken there, and the move changes nothing for it.
 * Organization resources (accounts, custom blocks) serve every workspace. A secret is satisfied
 * by one of the same name in the destination, and a folder by the same path there.
 */
export async function findMissingDependencies(
  tx: DbTransaction,
  scope: DependencyScope,
  referencesByItem: ReadonlyMap<string, WorkflowReferences>,
  moving: MovingItems
): Promise<Map<string, MissingDependency[]>> {
  const all = [...referencesByItem.values()]
  const resolved = new Map<PortableResourceKind, Resolved>()

  const labelled: Partial<Record<ForkRemapKind, Map<string, string>>> = {}
  for (const kind of Object.keys(LABELLED_KINDS) as Array<keyof typeof LABELLED_KINDS>) {
    for (const chunk of chunkArray(idsOf(all, kind), LABEL_LOOKUP_CHUNK)) {
      const found = await loadForkResourceLabels(tx, scope.sourceWorkspaceId, {
        [kind]: new Set(chunk),
      })
      labelled[kind] = new Map([...(labelled[kind] ?? []), ...(found[kind] ?? [])])
    }
  }
  const folderPaths = labelled['file-folder']
  const targetFolders =
    folderPaths && folderPaths.size > 0
      ? (
          await loadForkResourceLabels(tx, scope.targetWorkspaceId, {
            'file-folder': new Set(folderPaths.keys()),
          })
        )['file-folder']
      : undefined
  for (const [kind, dependencyKind] of Object.entries(LABELLED_KINDS) as Array<
    [keyof typeof LABELLED_KINDS, RetiredItemDependencyKind]
  >) {
    const map: Resolved = new Map()
    for (const [id, name] of labelled[kind] ?? []) {
      if (kind === 'file-folder' && targetFolders?.has(id)) continue
      map.set(id, {
        kind: dependencyKind,
        id,
        name: kind === 'file-folder' ? id : name,
        ...(kind === 'table' || kind === 'knowledge-base'
          ? { movingId: id, movingKind: dependencyKind as 'table' | 'knowledge_base' }
          : {}),
      })
    }
    resolved.set(kind, map)
  }

  const workflowIds = idsOf(all, 'workflow')
  if (workflowIds.length > 0) {
    const rows = await tx
      .select({ id: workflow.id, name: workflow.name })
      .from(workflow)
      .where(
        and(
          anyOf(workflow.id, workflowIds),
          eq(workflow.workspaceId, scope.sourceWorkspaceId),
          isNull(workflow.archivedAt)
        )
      )
    resolved.set(
      'workflow',
      new Map(
        rows.map((row) => [
          row.id,
          { kind: 'workflow', ...row, movingId: row.id, movingKind: 'workflow' as const },
        ])
      )
    )
  }

  const documentIds = idsOf(all, 'knowledge-document')
  if (documentIds.length > 0) {
    const rows = await tx
      .select({ id: document.id, baseId: knowledgeBase.id, baseName: knowledgeBase.name })
      .from(document)
      .innerJoin(knowledgeBase, eq(knowledgeBase.id, document.knowledgeBaseId))
      .where(
        and(
          anyOf(document.id, documentIds),
          eq(knowledgeBase.workspaceId, scope.sourceWorkspaceId),
          isNull(knowledgeBase.deletedAt),
          isNull(document.deletedAt),
          isNull(document.archivedAt)
        )
      )
    resolved.set(
      'knowledge-document',
      new Map(
        rows.map((row) => [
          row.id,
          {
            kind: 'knowledge_base',
            id: row.baseId,
            name: row.baseName,
            movingId: row.baseId,
            movingKind: 'knowledge_base' as const,
          },
        ])
      )
    )
  }

  /** A file is named by its storage key in a file field, and by either when typed by hand. */
  const fileRefs = idsOf(all, 'file')
  if (fileRefs.length > 0) {
    const rows = await tx
      .select({ id: workspaceFiles.id, key: workspaceFiles.key, name: workspaceFiles.originalName })
      .from(workspaceFiles)
      .where(
        and(
          fileOwnerCondition({ entityType: 'workspace', entityId: scope.sourceWorkspaceId }),
          isNull(workspaceFiles.deletedAt),
          or(anyOf(workspaceFiles.id, fileRefs), anyOf(workspaceFiles.key, fileRefs))
        )
      )
    const map: Resolved = new Map()
    for (const row of rows) {
      const missing = {
        kind: 'file' as const,
        id: row.id,
        name: row.name,
        movingId: row.id,
        movingKind: 'file' as const,
      }
      map.set(row.id, missing)
      map.set(row.key, missing)
    }
    resolved.set('file', map)
  }

  /** A custom block belongs to the organization, but runs a workflow that may stay behind. */
  const blockTypes = idsOf(all, 'custom-block')
  if (blockTypes.length > 0) {
    const rows = await tx
      .select({
        id: customBlock.id,
        type: customBlock.type,
        name: customBlock.name,
        workflowId: customBlock.workflowId,
      })
      .from(customBlock)
      .innerJoin(workflow, eq(workflow.id, customBlock.workflowId))
      .where(
        and(
          eq(customBlock.organizationId, scope.organizationId),
          anyOf(customBlock.type, blockTypes),
          eq(workflow.workspaceId, scope.sourceWorkspaceId),
          isNull(workflow.archivedAt)
        )
      )
    resolved.set(
      'custom-block',
      new Map(
        rows.map((row) => [
          row.type,
          {
            kind: 'custom_block',
            id: row.id,
            name: row.name,
            movingId: row.workflowId,
            movingKind: 'workflow' as const,
          },
        ])
      )
    )
  }

  const envKeys = idsOf(all, 'env-var')
  if (envKeys.length > 0) {
    const [sourceKeys, targetKeys] = [
      await getWorkspaceEnvKeys(tx, scope.sourceWorkspaceId),
      await getWorkspaceEnvKeys(tx, scope.targetWorkspaceId),
    ]
    resolved.set(
      'env-var',
      new Map(
        envKeys
          .filter((key) => sourceKeys.has(key) && !targetKeys.has(key))
          .map((key) => [key, { kind: 'environment_variable', id: key, name: key }])
      )
    )
  }

  const missingByItem = new Map<string, MissingDependency[]>()
  for (const [itemId, references] of referencesByItem) {
    const missing = new Map<string, MissingDependency>()
    for (const [kind, ids] of references) {
      const map = resolved.get(kind)
      if (!map) continue
      for (const id of ids) {
        const entry = map.get(id)
        if (!entry) continue
        if (entry.movingKind && entry.movingId && moving[entry.movingKind].has(entry.movingId)) {
          continue
        }
        missing.set(`${entry.kind}:${entry.id}`, {
          kind: entry.kind,
          id: entry.id,
          name: entry.name,
        })
      }
    }
    if (missing.size > 0) {
      missingByItem.set(
        itemId,
        [...missing.values()].sort(
          (left, right) =>
            compareStrings(left.kind, right.kind) || compareStrings(left.name, right.name)
        )
      )
    }
  }
  return missingByItem
}
