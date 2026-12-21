import { AuditAction, AuditResourceType } from '@sim/audit'
import type { Principal } from '@sim/auth/principal'
import { createLogger } from '@sim/logger'
import { recordContentUse } from '@/lib/content-use/record'
import { ContentRefusedError, type WorkspaceUseCaseAuditEntry } from '@/lib/core/application'
import { ForbiddenOperationError } from '@/lib/core/application/forbidden'
import { OrchestrationError } from '@/lib/core/orchestration/types'
import { generateRequestId } from '@/lib/core/utils/request'
import {
  createDurableSecretProvenanceRegistry,
  type DurableSecretProvenance,
} from '@/lib/execution/durable-secret-provenance'
import { reportDurableSecretProvenanceRefusal } from '@/lib/execution/durable-secret-provenance-telemetry'
import { admitKnowledgeChunks } from '@/lib/knowledge/application/admit-knowledge-content'
import { defineAuthorizedKnowledgeUseCase } from '@/lib/knowledge/application/authorized-knowledge-use-case'
import { resolveKnowledgeAttributedUserId } from '@/lib/knowledge/application/billing'
import { KnowledgeDocumentNotReadyError } from '@/lib/knowledge/application/chunk-errors'
import {
  type ActiveKnowledgeDocumentContext,
  resolveActiveKnowledgeChunkContext,
  resolveCanonicalActiveKnowledgeDocumentContext,
} from '@/lib/knowledge/application/contexts'
import { knowledgeOperations } from '@/lib/knowledge/application/operations'
import {
  batchChunkOperation,
  createChunk,
  deleteChunk,
  queryChunks,
  updateChunk,
} from '@/lib/knowledge/chunks/service'
import type { ChunkFilters } from '@/lib/knowledge/chunks/types'
import { runWithKnowledgeModelInputProvenance } from '@/lib/knowledge/model-input-provenance'
import type { KnowledgeDocumentSnapshot } from '@/lib/knowledge/secret-provenance'
import { calculateCost } from '@/providers/utils'

const logger = createLogger('KnowledgeChunkApplication')

interface KnowledgeDocumentChunkInput {
  knowledgeBaseId: string
  documentId: string
  assertedWorkspaceId?: string
  assertedOrganizationId?: string
}

interface KnowledgeChunkInput extends KnowledgeDocumentChunkInput {
  chunkId: string
}

interface ResolveChunkProvenanceInput {
  userId: string
  workspaceId?: string
}

export interface ListKnowledgeChunksInput extends KnowledgeDocumentChunkInput, ChunkFilters {}

export interface CreateKnowledgeChunkInput extends KnowledgeDocumentChunkInput {
  content: string
  enabled?: boolean
  resolveContentProvenance(input: ResolveChunkProvenanceInput): DurableSecretProvenance | undefined
}

export interface UpdateKnowledgeChunkInput extends KnowledgeChunkInput {
  content?: string
  enabled?: boolean
  resolveContentProvenance(input: ResolveChunkProvenanceInput): DurableSecretProvenance | undefined
}

export interface BulkKnowledgeChunksInput extends KnowledgeDocumentChunkInput {
  operation: 'enable' | 'disable' | 'delete'
  chunkIds: string[]
}

/**
 * One chunk a result returns. A read is refused on its own when its gate refuses it; a committed
 * write completes and then answers with the refusal (see `admitWrittenContent`).
 */
async function requireAdmittedChunk(
  principal: Principal,
  documentId: string,
  chunk: { id: string; content: string },
  options: {
    written?: boolean
    shown?: Record<string, unknown>
    snapshot?: KnowledgeDocumentSnapshot
  } = {}
): Promise<void> {
  /** `shown` is every other field the response adds beside the chunk, such as its document name. */
  const value = options.shown ? { ...chunk, ...options.shown } : chunk
  const admitted = await admitKnowledgeChunks(
    principal,
    [{ id: chunk.id, documentId, content: chunk.content, value, snapshot: options.snapshot }],
    { written: options.written }
  )
  if (!options.written && !admitted.has(chunk.id)) throw new ContentRefusedError('knowledge-chunk')
}

function requireChunkReadable(context: ActiveKnowledgeDocumentContext): void {
  if (context.document.processingStatus !== 'completed') {
    throw new KnowledgeDocumentNotReadyError(context.document.processingStatus)
  }
}

function requireChunkWritable(context: ActiveKnowledgeDocumentContext): void {
  if (context.document.connectorId) {
    throw new ForbiddenOperationError(
      'CONNECTOR_MANAGED_RESOURCE_READ_ONLY',
      'Chunks from connector-synced documents are read-only'
    )
  }
}

/** A change to the text search reads from a document. Never the text itself. */
function chunkChangeAudit(
  context: ActiveKnowledgeDocumentContext,
  op:
    | 'add_chunk'
    | 'update_chunk'
    | 'delete_chunk'
    | `bulk_${BulkKnowledgeChunksInput['operation']}_chunks`,
  chunkCount: number,
  metadata: { chunkId?: string; updatedFields?: string[]; enabled?: boolean } = {}
): WorkspaceUseCaseAuditEntry {
  const { filename } = context.document
  return {
    action: AuditAction.DOCUMENT_UPDATED,
    resourceType: AuditResourceType.DOCUMENT,
    resourceId: context.documentId,
    resourceName: filename,
    description: `Changed ${chunkCount} chunk(s) of document "${filename}" in knowledge base "${context.knowledgeBase.name}"`,
    metadata: {
      op,
      chunkCount,
      knowledgeBaseId: context.knowledgeBaseId,
      knowledgeBaseName: context.knowledgeBase.name,
      ...metadata,
    },
  }
}

export const listKnowledgeChunks = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.listChunks,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: ListKnowledgeChunksInput
  }) => resolveCanonicalActiveKnowledgeDocumentContext(input, principal),
  async execute({ principal, input, context }) {
    if (input.requireEnabledDocument && !context.document.enabled) {
      throw new OrchestrationError('not_found', 'Document not found')
    }
    requireChunkReadable(context)
    const {
      knowledgeBaseId: _knowledgeBaseId,
      documentId,
      assertedWorkspaceId: _scope,
      assertedOrganizationId: _organizationScope,
      ...filters
    } = input
    const result = await queryChunks(
      documentId,
      filters,
      generateRequestId(),
      await context.access.get()
    )
    const admitted = await admitKnowledgeChunks(
      principal,
      result.chunks.map((chunk) => ({
        id: chunk.id,
        documentId,
        content: chunk.content,
        value: chunk,
      }))
    )
    const chunks = result.chunks.filter((chunk) => admitted.has(chunk.id))
    return {
      ...result,
      chunks,
      workspaceId: context.workspaceId,
      documentId,
    }
  },
  afterSuccess: ({ result }) => {
    if (result.chunks.length) recordContentUse({ documentIds: [result.documentId] })
  },
})

export const readKnowledgeChunk = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.readChunk,
  resolveContext: ({ principal, input }: { principal: Principal; input: KnowledgeChunkInput }) =>
    resolveActiveKnowledgeChunkContext(input, principal),
  async execute({ principal, context }) {
    requireChunkReadable(context)
    await requireAdmittedChunk(principal, context.documentId, context.chunk)
    return {
      chunk: context.chunk,
      workspaceId: context.workspaceId,
      documentId: context.documentId,
    }
  },
  afterSuccess: ({ result }) => recordContentUse({ documentIds: [result.documentId] }),
})

export const createKnowledgeChunk = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.createChunk,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: CreateKnowledgeChunkInput
  }) => resolveCanonicalActiveKnowledgeDocumentContext(input, principal),
  async execute({ principal, input, context }) {
    requireChunkWritable(context)
    if (context.document.processingStatus === 'failed') {
      throw new OrchestrationError('validation', 'Cannot add chunks to failed document')
    }
    const userId = resolveKnowledgeAttributedUserId(principal, context)
    const provenance = input.resolveContentProvenance({ userId, workspaceId: context.workspaceId })
    if (provenance?.status === 'unknown') {
      reportDurableSecretProvenanceRefusal({
        surface: 'knowledge',
        cause: 'knowledge-chunk-source-unavailable',
        workspaceId: context.workspaceId,
        resourceId: context.documentId,
      })
      throw new OrchestrationError('validation', 'Knowledge chunk secret provenance is unavailable')
    }
    const registry = provenance
      ? await createDurableSecretProvenanceRegistry(provenance, {
          userId,
          ...(context.workspaceId ? { workspaceId: context.workspaceId } : {}),
        })
      : undefined
    const chunk = await runWithKnowledgeModelInputProvenance(registry, () =>
      createChunk(
        context.knowledgeBaseId,
        context.documentId,
        { content: input.content, enabled: input.enabled },
        generateRequestId(),
        context.workspaceId,
        provenance
      )
    )
    let cost: ReturnType<typeof calculateCost> | null = null
    try {
      cost = calculateCost(context.knowledgeBase.embeddingModel, chunk.tokenCount, 0, false)
    } catch (error) {
      logger.warn('Failed to calculate cost for chunk upload', { error })
    }
    await requireAdmittedChunk(principal, context.documentId, chunk, {
      written: true,
      shown: { documentId: context.documentId, documentName: context.document.filename },
      snapshot: { filename: context.document.filename },
    })
    return {
      chunk: {
        ...chunk,
        documentId: context.documentId,
        documentName: context.document.filename,
        ...(cost
          ? {
              cost: {
                input: cost.input,
                output: cost.output,
                total: cost.total,
                tokens: { prompt: chunk.tokenCount, completion: 0, total: chunk.tokenCount },
                model: context.knowledgeBase.embeddingModel,
                pricing: cost.pricing,
              },
            }
          : {}),
      },
      provenance,
      workspaceId: context.workspaceId,
      userId,
    }
  },
  projectAudit: ({ context, result }) =>
    chunkChangeAudit(context, 'add_chunk', 1, { chunkId: result.chunk.id }),
})

export const updateKnowledgeChunk = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.updateChunk,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: UpdateKnowledgeChunkInput
  }) => resolveActiveKnowledgeChunkContext(input, principal),
  async execute({ principal, input, context }) {
    requireChunkReadable(context)
    requireChunkWritable(context)
    const userId = resolveKnowledgeAttributedUserId(principal, context)
    const provenance = input.resolveContentProvenance({ userId, workspaceId: context.workspaceId })
    if (provenance?.status === 'unknown') {
      reportDurableSecretProvenanceRefusal({
        surface: 'knowledge',
        cause: 'knowledge-chunk-source-unavailable',
        workspaceId: context.workspaceId,
        resourceId: context.documentId,
      })
      throw new OrchestrationError('validation', 'Knowledge chunk secret provenance is unavailable')
    }
    const registry = provenance
      ? await createDurableSecretProvenanceRegistry(provenance, {
          userId,
          ...(context.workspaceId ? { workspaceId: context.workspaceId } : {}),
        })
      : undefined
    const chunk = await runWithKnowledgeModelInputProvenance(registry, () =>
      updateChunk(
        context.chunkId,
        { content: input.content, enabled: input.enabled },
        generateRequestId(),
        context.workspaceId,
        provenance
      )
    )
    await requireAdmittedChunk(principal, context.documentId, chunk, { written: true })
    return { chunk, workspaceId: context.workspaceId, documentId: context.documentId }
  },
  projectAudit: ({ input, context }) =>
    chunkChangeAudit(context, 'update_chunk', 1, {
      chunkId: context.chunkId,
      updatedFields: [
        ...(input.content !== undefined ? ['content'] : []),
        ...(input.enabled !== undefined ? ['enabled'] : []),
      ],
      ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
    }),
})

export const deleteKnowledgeChunk = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.deleteChunk,
  resolveContext: ({ principal, input }: { principal: Principal; input: KnowledgeChunkInput }) =>
    resolveActiveKnowledgeChunkContext(input, principal),
  async execute({ context }) {
    requireChunkReadable(context)
    requireChunkWritable(context)
    await deleteChunk(context.chunkId, context.documentId, generateRequestId())
    return { deleted: true as const }
  },
  projectAudit: ({ context }) =>
    chunkChangeAudit(context, 'delete_chunk', 1, { chunkId: context.chunkId }),
})

export const bulkUpdateKnowledgeChunks = defineAuthorizedKnowledgeUseCase({
  operation: knowledgeOperations.bulkChunks,
  resolveContext: ({
    principal,
    input,
  }: {
    principal: Principal
    input: BulkKnowledgeChunksInput
  }) => resolveCanonicalActiveKnowledgeDocumentContext(input, principal),
  async execute({ input, context }) {
    requireChunkWritable(context)
    const result = await batchChunkOperation(
      context.documentId,
      input.operation,
      input.chunkIds,
      generateRequestId()
    )
    return {
      operation: input.operation,
      successCount: result.processed,
      errorCount: result.errors.length,
      processed: result.processed,
      errors: result.errors,
    }
  },
  projectAudit: ({ context, result }) =>
    result.successCount > 0
      ? chunkChangeAudit(context, `bulk_${result.operation}_chunks`, result.successCount)
      : [],
})
