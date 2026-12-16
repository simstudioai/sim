import type { Principal } from '@sim/auth/principal'
import { db } from '@sim/db'
import { document as documentTable, embedding, organization } from '@sim/db/schema'
import { and, eq, getTableColumns } from 'drizzle-orm'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { type ResourceOwner, resourceScopeFromOwner } from '@/lib/core/resource-scope'
import { knowledgeAccessCondition } from '@/lib/knowledge/access/predicate'
import { createKnowledgeAccessProvider } from '@/lib/knowledge/access/scope'
import type { KnowledgeAccessProvider, KnowledgeAccessScope } from '@/lib/knowledge/access/types'
import type { ActiveKnowledgeBaseReference } from '@/lib/knowledge/active-base-reference'
import type {
  KnowledgeAuthorizationContext,
  KnowledgeOrganizationAuthorizationContext,
} from '@/lib/knowledge/application/authorization'
import {
  type ActiveKnowledgeConnectorReference,
  getActiveKnowledgeConnectorReference,
  getRestorableKnowledgeConnectorReference,
} from '@/lib/knowledge/connectors/service'
import type { ActiveKnowledgeDocument } from '@/lib/knowledge/documents/service'
import { getKnowledgeDocument, getKnowledgeDocumentById } from '@/lib/knowledge/documents/service'
import {
  getRestorableKnowledgeBase,
  type RestorableKnowledgeBase,
} from '@/lib/knowledge/orchestration/restore'
import { getActiveKnowledgeBaseReference } from '@/lib/knowledge/service'
import { getTagDefinitionById } from '@/lib/knowledge/tags/service'
import type { DocumentTagDefinition } from '@/lib/knowledge/tags/types'
import {
  loadActiveWorkspaceApplicationContext,
  loadWorkspaceApplicationContext,
} from '@/lib/workspaces/application/context'

export interface KnowledgeWorkspaceContext extends KnowledgeAuthorizationContext {
  billedAccountUserId: string
}

export interface KnowledgeOrganizationContext extends KnowledgeOrganizationAuthorizationContext {}

export type KnowledgeResourceContext = KnowledgeWorkspaceContext | KnowledgeOrganizationContext

export async function resolveKnowledgeOrganizationContext(input: {
  organizationId: string
}): Promise<KnowledgeOrganizationContext> {
  const [row] = await db
    .select({ id: organization.id })
    .from(organization)
    .where(eq(organization.id, input.organizationId))
    .limit(1)
  if (!row) throw new OrchestrationError('not_found', 'Organization not found')
  return { organizationId: row.id, workspaceId: undefined }
}

/**
 * What the calling principal may read within this knowledge base, resolved
 * lazily so a write-only operation never pays for it. Every document loader
 * requires the resolved scope; the resolvers below await it before loading a
 * document, so a document the caller may not read is reported as absent from
 * the very first read.
 */
interface KnowledgeAccessBearingContext {
  access: KnowledgeAccessProvider
}

/** A canonical child reuses only its own bounded source admission throughout the operation. */
function narrowKnowledgeAccessProvider(
  provider: KnowledgeAccessProvider,
  resolve: () => Promise<KnowledgeAccessScope>
): KnowledgeAccessProvider {
  let pending: Promise<KnowledgeAccessScope> | undefined
  return {
    ...provider,
    get() {
      pending ??= resolve().catch((error: unknown) => {
        pending = undefined
        throw error
      })
      return pending
    },
  }
}

export interface ActiveKnowledgeBaseContext
  extends KnowledgeWorkspaceContext,
    KnowledgeAccessBearingContext {
  knowledgeBaseId: string
  knowledgeBase: ActiveKnowledgeBaseReference
}

export type ActiveKnowledgeResourceBaseContext = KnowledgeResourceContext &
  KnowledgeAccessBearingContext & {
    knowledgeBaseId: string
    knowledgeBase: ActiveKnowledgeBaseReference
  }

export type ActiveKnowledgeDocumentContext = ActiveKnowledgeResourceBaseContext & {
  documentId: string
  document: ActiveKnowledgeDocument
}

export type ActiveKnowledgeTagContext = ActiveKnowledgeResourceBaseContext & {
  tagDefinitionId: string
  tagDefinition: DocumentTagDefinition
}

export type ActiveKnowledgeConnectorContext = ActiveKnowledgeResourceBaseContext & {
  connectorId: string
  connector: ActiveKnowledgeConnectorReference
}

export type ActiveKnowledgeChunkContext = ActiveKnowledgeDocumentContext & {
  chunkId: string
  /** The full stored row: every tag slot keeps its column type, so date slots are `Date`. */
  chunk: typeof embedding.$inferSelect
}

/**
 * A knowledge base loaded regardless of `deletedAt`, for the one operation that
 * targets an archived row. It carries the restorable identity rather than the
 * full {@link ActiveKnowledgeBaseReference}, which is all the restore needs and all
 * the archived read projects.
 */
export type ArchivedKnowledgeBaseContext = KnowledgeWorkspaceContext & {
  knowledgeBaseId: string
  restorableKnowledgeBase: RestorableKnowledgeBase
}

async function loadKnowledgeWorkspaceContext(
  workspaceId: string
): Promise<KnowledgeWorkspaceContext | null> {
  return loadActiveWorkspaceApplicationContext(workspaceId)
}

export async function loadKnowledgeWorkspaceAuthorizationContext(
  workspaceId: string,
  options: { includeArchived?: boolean } = {}
): Promise<KnowledgeWorkspaceContext | null> {
  return loadWorkspaceApplicationContext(workspaceId, options)
}

export async function resolveKnowledgeWorkspaceContext(input: {
  workspaceId: string
}): Promise<KnowledgeWorkspaceContext> {
  const context = await loadKnowledgeWorkspaceContext(input.workspaceId)
  if (!context) throw new OrchestrationError('not_found', 'Workspace not found')
  return context
}

/**
 * Loads a knowledge base and asserts it lives in `workspaceId` when the caller named one.
 *
 * Shared by both resolvers below so the not-found concealment — a base outside the asserted
 * workspace is reported as missing, never as forbidden — and the guard concealing organization
 * search indexes from workspace operations are written once.
 */
async function requireKnowledgeBase(knowledgeBaseId: string, workspaceId: string | undefined) {
  const knowledgeBase = await getActiveKnowledgeBaseReference(knowledgeBaseId)
  if (
    !knowledgeBase?.workspaceId ||
    (workspaceId !== undefined && knowledgeBase.workspaceId !== workspaceId)
  ) {
    throw new OrchestrationError('not_found', 'Knowledge base not found')
  }
  /** The guard above proves `workspaceId` is set; carry that into the type so callers see it. */
  return knowledgeBase as typeof knowledgeBase & { workspaceId: string }
}

export async function resolveActiveKnowledgeBaseContext(
  input: {
    knowledgeBaseId: string
    assertedWorkspaceId?: string
    assertedOrganizationId?: string
  },
  principal: Principal
): Promise<ActiveKnowledgeBaseContext> {
  const knowledgeBase = await requireKnowledgeBase(input.knowledgeBaseId, input.assertedWorkspaceId)
  const workspaceContext = await loadKnowledgeWorkspaceContext(knowledgeBase.workspaceId)
  if (!workspaceContext) throw new OrchestrationError('not_found', 'Knowledge base not found')
  return {
    ...workspaceContext,
    knowledgeBaseId: knowledgeBase.id,
    knowledgeBase,
    access: createKnowledgeAccessProvider(principal, {
      workspaceId: knowledgeBase.workspaceId,
      knowledgeBaseIds: [knowledgeBase.id],
    }),
  }
}

/**
 * Resolves one knowledge base against a workspace context the caller already loaded.
 *
 * Same result as {@link resolveActiveKnowledgeBaseContext}, minus its workspace load. A batch has
 * that context in hand before the first item — it is what bounded and authorized the request —
 * and it cannot differ per item, so re-resolving it once per base is a whole extra query each.
 */
export async function resolveActiveKnowledgeBaseInWorkspace(
  knowledgeBaseId: string,
  workspaceContext: KnowledgeWorkspaceContext,
  principal: Principal
): Promise<ActiveKnowledgeBaseContext> {
  const knowledgeBase = await requireKnowledgeBase(knowledgeBaseId, workspaceContext.workspaceId)
  return {
    ...workspaceContext,
    knowledgeBaseId: knowledgeBase.id,
    knowledgeBase,
    access: createKnowledgeAccessProvider(principal, {
      workspaceId: workspaceContext.workspaceId,
      knowledgeBaseIds: [knowledgeBase.id],
    }),
  }
}

/**
 * Loads a soft-deleted knowledge base and the workspace context that authorizes
 * restoring it.
 *
 * The workspace is loaded with `includeArchived`, because archiving a workspace
 * archives everything under it and a restore has to be able to reach both.
 *
 * Organization search indexes are not part of workspace restore. Reporting them
 * as missing applies the same concealment as {@link requireKnowledgeBase}.
 */
export async function resolveArchivedKnowledgeBaseContext(input: {
  knowledgeBaseId: string
  assertedWorkspaceId?: string
}): Promise<ArchivedKnowledgeBaseContext> {
  const knowledgeBase = await getRestorableKnowledgeBase(input.knowledgeBaseId)
  if (
    !knowledgeBase?.workspaceId ||
    (input.assertedWorkspaceId !== undefined &&
      knowledgeBase.workspaceId !== input.assertedWorkspaceId)
  ) {
    throw new OrchestrationError('not_found', 'Knowledge base not found')
  }
  const workspaceContext = await loadKnowledgeWorkspaceAuthorizationContext(
    knowledgeBase.workspaceId,
    { includeArchived: true }
  )
  if (!workspaceContext) throw new OrchestrationError('not_found', 'Knowledge base not found')
  return {
    ...workspaceContext,
    knowledgeBaseId: knowledgeBase.id,
    restorableKnowledgeBase: knowledgeBase,
  }
}

export async function resolveActiveKnowledgeResourceContext(
  input: {
    knowledgeBaseId: string
    assertedWorkspaceId?: string
    assertedOrganizationId?: string
  },
  principal: Principal
): Promise<ActiveKnowledgeResourceBaseContext> {
  const knowledgeBase = await getActiveKnowledgeBaseReference(input.knowledgeBaseId)
  if (
    !knowledgeBase ||
    (input.assertedOrganizationId !== undefined &&
      knowledgeBase.organizationId !== input.assertedOrganizationId) ||
    (input.assertedWorkspaceId !== undefined &&
      knowledgeBase.workspaceId !== input.assertedWorkspaceId)
  ) {
    throw new OrchestrationError('not_found', 'Knowledge base not found')
  }
  if (knowledgeBase.organizationId) {
    if (knowledgeBase.workspaceId)
      throw new OrchestrationError('not_found', 'Knowledge base not found')
    const owner = await resolveKnowledgeOrganizationContext({
      organizationId: knowledgeBase.organizationId,
    })
    return {
      ...owner,
      knowledgeBaseId: knowledgeBase.id,
      knowledgeBase,
      access: createKnowledgeAccessProvider(principal, {
        ...owner,
        knowledgeBaseIds: [knowledgeBase.id],
      }),
    }
  }
  if (!knowledgeBase.workspaceId) {
    throw new OrchestrationError('not_found', 'Knowledge base not found')
  }
  const workspaceContext = await loadKnowledgeWorkspaceContext(knowledgeBase.workspaceId)
  if (!workspaceContext) throw new OrchestrationError('not_found', 'Knowledge base not found')
  return {
    ...workspaceContext,
    knowledgeBaseId: knowledgeBase.id,
    knowledgeBase,
    access: createKnowledgeAccessProvider(principal, {
      workspaceId: knowledgeBase.workspaceId,
      knowledgeBaseIds: [knowledgeBase.id],
    }),
  }
}

export async function resolveActiveKnowledgeDocumentContext(
  input: {
    knowledgeBaseId: string
    documentId: string
    assertedWorkspaceId?: string
    assertedOrganizationId?: string
  },
  principal: Principal
): Promise<ActiveKnowledgeDocumentContext> {
  const context = await resolveActiveKnowledgeResourceContext(input, principal)
  const access = narrowKnowledgeAccessProvider(context.access, () =>
    context.access.getForDocuments([input.documentId])
  )
  const document = await getKnowledgeDocument(
    context.knowledgeBaseId,
    input.documentId,
    await access.get()
  )
  if (!document) throw new OrchestrationError('not_found', 'Document not found')
  return {
    ...context,
    access,
    documentId: document.id,
    document,
  }
}

/**
 * Resolves a document by its canonical id and only then trusts the asserted
 * parent. The access scope needs the workspace, which is only known once the
 * asserted knowledge base is loaded, so the base is resolved first and the
 * document is then required to belong to it — a mismatch is concealed as
 * not-found exactly as before.
 */
export async function resolveCanonicalActiveKnowledgeDocumentContext(
  input: {
    knowledgeBaseId: string
    documentId: string
    assertedWorkspaceId?: string
    assertedOrganizationId?: string
  },
  principal: Principal
): Promise<ActiveKnowledgeDocumentContext> {
  const context = await resolveActiveKnowledgeResourceContext(input, principal)
  const access = narrowKnowledgeAccessProvider(context.access, () =>
    context.access.getForDocuments([input.documentId])
  )
  const document = await getKnowledgeDocumentById(input.documentId, await access.get())
  if (!document || document.knowledgeBaseId !== context.knowledgeBaseId) {
    throw new OrchestrationError('not_found', 'Document not found')
  }
  return {
    ...context,
    access,
    documentId: document.id,
    document,
  }
}

export async function resolveActiveKnowledgeChunkContext(
  input: {
    knowledgeBaseId: string
    documentId: string
    chunkId: string
    assertedWorkspaceId?: string
    assertedOrganizationId?: string
  },
  principal: Principal
): Promise<ActiveKnowledgeChunkContext> {
  const [reference] = await db
    .select({
      id: embedding.id,
      documentId: embedding.documentId,
      knowledgeBaseId: embedding.knowledgeBaseId,
    })
    .from(embedding)
    .where(and(eq(embedding.id, input.chunkId), eq(embedding.documentId, input.documentId)))
    .limit(1)
  if (!reference || reference.knowledgeBaseId !== input.knowledgeBaseId) {
    throw new OrchestrationError('not_found', 'Chunk not found')
  }
  const context = await resolveCanonicalActiveKnowledgeDocumentContext(input, principal)
  const [chunk] = await db
    .select(getTableColumns(embedding))
    .from(embedding)
    .innerJoin(documentTable, eq(documentTable.id, embedding.documentId))
    .where(
      and(
        eq(embedding.id, reference.id),
        eq(embedding.documentId, context.documentId),
        knowledgeAccessCondition(await context.access.get())
      )
    )
    .limit(1)
  if (!chunk) throw new OrchestrationError('not_found', 'Chunk not found')
  return {
    ...context,
    chunkId: chunk.id,
    chunk,
  }
}

export async function resolveActiveKnowledgeTagContext(
  input: {
    tagDefinitionId: string
    knowledgeBaseId?: string
    assertedWorkspaceId?: string
    assertedOrganizationId?: string
  },
  principal: Principal
): Promise<ActiveKnowledgeTagContext> {
  const tagDefinition = await getTagDefinitionById(input.tagDefinitionId)
  if (
    !tagDefinition ||
    (input.knowledgeBaseId && tagDefinition.knowledgeBaseId !== input.knowledgeBaseId)
  ) {
    throw new OrchestrationError('not_found', 'Tag definition not found')
  }
  const context = await resolveActiveKnowledgeResourceContext(
    {
      knowledgeBaseId: tagDefinition.knowledgeBaseId,
      assertedWorkspaceId: input.assertedWorkspaceId,
      assertedOrganizationId: input.assertedOrganizationId,
    },
    principal
  )
  return {
    ...context,
    tagDefinitionId: tagDefinition.id,
    tagDefinition,
  }
}

interface KnowledgeConnectorContextInput {
  connectorId: string
  knowledgeBaseId?: string
  assertedWorkspaceId?: string
  assertedOrganizationId?: string
}

export function resolveActiveKnowledgeConnectorContext(
  input: KnowledgeConnectorContextInput,
  principal: Principal
): Promise<ActiveKnowledgeConnectorContext> {
  return resolveKnowledgeConnectorContext(input, principal, getActiveKnowledgeConnectorReference)
}

/**
 * A connector disconnected under a restore window, which only the restore can address, or a live
 * one, so that repeating a restore that already succeeded answers as it did the first time.
 */
export function resolveRestorableKnowledgeConnectorContext(
  input: KnowledgeConnectorContextInput,
  principal: Principal
): Promise<ActiveKnowledgeConnectorContext> {
  return resolveKnowledgeConnectorContext(
    input,
    principal,
    async (connectorId) =>
      (await getRestorableKnowledgeConnectorReference(connectorId)) ??
      getActiveKnowledgeConnectorReference(connectorId)
  )
}

async function resolveKnowledgeConnectorContext(
  input: KnowledgeConnectorContextInput,
  principal: Principal,
  readReference: (connectorId: string) => Promise<ActiveKnowledgeConnectorReference | null>
): Promise<ActiveKnowledgeConnectorContext> {
  const connector = await readReference(input.connectorId)
  if (
    !connector ||
    (input.knowledgeBaseId && connector.knowledgeBaseId !== input.knowledgeBaseId)
  ) {
    throw new OrchestrationError('not_found', 'Connector not found')
  }
  const context = await resolveActiveKnowledgeResourceContext(
    {
      knowledgeBaseId: connector.knowledgeBaseId,
      assertedWorkspaceId: input.assertedWorkspaceId,
      assertedOrganizationId: input.assertedOrganizationId,
    },
    principal
  )
  return {
    ...context,
    access: narrowKnowledgeAccessProvider(context.access, () =>
      context.access.getForConnectors([connector.id])
    ),
    connectorId: connector.id,
    connector,
  }
}

/** Resolves the canonical owner named by Search setup, without adopting another scope's index. */
export function resolveKnowledgeOwnerContext(
  input: ResourceOwner
): Promise<KnowledgeWorkspaceContext | KnowledgeOrganizationContext> {
  const scope = resourceScopeFromOwner(input)
  return scope.kind === 'workspace'
    ? resolveKnowledgeWorkspaceContext(scope)
    : resolveKnowledgeOrganizationContext(scope)
}
